use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use crate::database::Database;
use crate::database::repositories::ProviderRecord;
use crate::errors::AppError;
use crate::filesystem::model::ProviderType;
use crate::filesystem::service::FilesystemService;
use crate::providers::dropbox::{DropboxBackend, DropboxConfig};
use crate::providers::google_drive::{GoogleDriveBackend, GoogleDriveConfig};
use crate::providers::onedrive::{OneDriveBackend, OneDriveConfig};
use crate::providers::webdav::{WebDavBackend, WebDavConfig};
use crate::security::keyring_store::{SecretStore, StoredCredentials};

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const GOOGLE_SCOPES: &str = "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/userinfo.email";

const ONEDRIVE_AUTH_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const ONEDRIVE_TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const ONEDRIVE_SCOPES: &str = "offline_access Files.ReadWrite.All User.Read";

const DROPBOX_AUTH_URL: &str = "https://www.dropbox.com/oauth2/authorize";
const DROPBOX_TOKEN_URL: &str = "https://api.dropboxapi.com/oauth2/token";
pub const DROPBOX_LOOPBACK_PORTS: [u16; 3] = [53682, 53683, 53684];

async fn bind_oauth_listener(provider_type: ProviderType) -> Result<(TcpListener, u16), AppError> {
    if provider_type == ProviderType::Dropbox {
        for port in DROPBOX_LOOPBACK_PORTS {
            if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)).await {
                return Ok((listener, port));
            }
        }
        return Err(AppError::Network(
            "Could not bind Dropbox OAuth loopback port (53682, 53683, or 53684). Close conflicting local services and retry."
                .into(),
        ));
    }
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| AppError::Network(format!("failed to bind OAuth loopback port: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::Network(e.to_string()))?
        .port();
    Ok((listener, port))
}

#[derive(Debug, Clone)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
}

pub fn generate_pkce() -> PkcePair {
    let raw = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw.as_bytes());
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest);
    PkcePair {
        verifier,
        challenge,
    }
}

pub fn validate_oauth_authorize_url(url_str: &str) -> Result<Url, AppError> {
    let parsed = Url::parse(url_str)
        .map_err(|e| AppError::Security(format!("invalid OAuth URL: {e}")))?;
    if parsed.scheme() != "https" {
        return Err(AppError::Security("OAuth authorization URL must use HTTPS.".into()));
    }
    let host = parsed.host_str().unwrap_or_default();
    if host != "accounts.google.com" && host != "login.microsoftonline.com" && host != "www.dropbox.com"
    {
        return Err(AppError::Security(format!(
            "Untrusted OAuth authorization host '{host}'."
        )));
    }
    Ok(parsed)
}

#[derive(Deserialize)]
struct TokenEndpointResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
    token_type: Option<String>,
}

pub struct AuthManager {
    db: Arc<Database>,
    secrets: Arc<dyn SecretStore>,
    fs: Arc<FilesystemService>,
    http: reqwest::Client,
    refresh_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl AuthManager {
    pub fn new(
        db: Arc<Database>,
        secrets: Arc<dyn SecretStore>,
        fs: Arc<FilesystemService>,
    ) -> Result<Self, AppError> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| AppError::Network(format!("failed to create HTTP client: {e}")))?;
        Ok(Self {
            db,
            secrets,
            fs,
            http,
            refresh_locks: Mutex::new(HashMap::new()),
        })
    }

    pub fn restore_connected_providers(
        self: &Arc<Self>,
        _data_dir: &std::path::Path,
    ) -> Result<(), AppError> {
        let providers = self.db.list_providers()?;
        for record in providers {
            if record.provider_type.starts_with("portal_") {
                if !record.config_json.contains("\"authVerified\":true") {
                    let _ = self.db.delete_provider(&record.id);
                    continue;
                }
                let _ = self.db.update_provider_status_and_quota(
                    &record.id,
                    "connected",
                    None,
                    None,
                );
                continue;
            }
            let creds = match self.secrets.get_credentials(&record.id)? {
                Some(c) => c,
                None => {
                    let _ = self.db.update_provider_status_and_quota(
                        &record.id,
                        "reauth_required",
                        None,
                        None,
                    );
                    continue;
                }
            };
            match record.provider_type.as_str() {
                "google_drive" => {
                    let cfg: GoogleDriveConfig =
                        serde_json::from_str(&record.config_json).unwrap_or_default();
                    let backend = Arc::new(GoogleDriveBackend::new(
                        record.id.clone(),
                        cfg,
                        self.clone(),
                        self.http.clone(),
                    ));
                    self.fs.register_backend(record.id, backend)?;
                }
                "onedrive" => {
                    let cfg: OneDriveConfig =
                        serde_json::from_str(&record.config_json).unwrap_or_default();
                    let backend = Arc::new(OneDriveBackend::new(
                        record.id.clone(),
                        cfg,
                        self.clone(),
                        self.http.clone(),
                    ));
                    self.fs.register_backend(record.id, backend)?;
                }
                "dropbox" => {
                    let cfg: DropboxConfig =
                        serde_json::from_str(&record.config_json).unwrap_or_default();
                    let backend = Arc::new(DropboxBackend::new(
                        record.id.clone(),
                        cfg,
                        self.clone(),
                        self.http.clone(),
                    ));
                    self.fs.register_backend(record.id, backend)?;
                }
                "webdav" => {
                    if let StoredCredentials::Basic { username, password } = creds {
                        let cfg: WebDavConfig = serde_json::from_str(&record.config_json)
                            .map_err(|e| AppError::Database(e.to_string()))?;
                        let backend = Arc::new(WebDavBackend::new(
                            record.id.clone(),
                            cfg,
                            username,
                            password,
                            self.http.clone(),
                        )?);
                        self.fs.register_backend(record.id, backend)?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }

    pub async fn connect_webdav(
        self: &Arc<Self>,
        server_url: String,
        username: String,
        password: String,
        display_name: Option<String>,
    ) -> Result<ProviderRecord, AppError> {
        let cfg = WebDavConfig::validated(server_url)?;
        let clean_user = username.trim().to_string();
        if clean_user.is_empty() || password.is_empty() {
            return Err(AppError::Invalid(
                "WebDAV username and password are required.".into(),
            ));
        }

        let provider_id = format!("prov-{}", uuid::Uuid::new_v4().simple());
        let backend = Arc::new(WebDavBackend::new(
            provider_id.clone(),
            cfg.clone(),
            clean_user.clone(),
            password.clone(),
            self.http.clone(),
        )?);

        // Verify real remote connection via PROPFIND before saving credentials.
        use crate::filesystem::traits::StorageBackend;
        backend
            .list_dir("root", None, 1)
            .await
            .map_err(AppError::from)?;
        let quota = backend.get_quota().await.ok();

        let creds = StoredCredentials::Basic {
            username: clean_user.clone(),
            password,
        };
        self.secrets.set_credentials(&provider_id, &creds)?;

        let now = chrono::Utc::now().to_rfc3339();
        let account_identifier = format!("{}@{}", clean_user, cfg.base_url);
        let label = display_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("WebDAV ({})", cfg.host_label()));

        let record = ProviderRecord {
            id: provider_id.clone(),
            provider_type: ProviderType::Webdav.as_str().to_string(),
            display_name: label,
            account_identifier,
            connection_status: "connected".into(),
            root_identifier: "root".into(),
            config_json: serde_json::to_string(&cfg)
                .map_err(|e| AppError::Database(e.to_string()))?,
            total_bytes: quota.as_ref().and_then(|q| q.total_bytes.map(|v| v as i64)),
            used_bytes: quota.as_ref().and_then(|q| q.used_bytes.map(|v| v as i64)),
            created_at: now.clone(),
            updated_at: now,
        };

        if let Err(err) = self.db.upsert_provider(&record) {
            let _ = self.secrets.delete_credentials(&provider_id);
            return Err(err);
        }

        self.fs.register_backend(provider_id, backend)?;
        Ok(record)
    }

    pub async fn connect_dropbox_token(
        self: &Arc<Self>,
        access_token: String,
        display_name_override: Option<String>,
    ) -> Result<ProviderRecord, AppError> {
        let token = access_token.trim().to_string();
        if token.is_empty() {
            return Err(AppError::Invalid("Dropbox access token cannot be empty.".into()));
        }
        let provider_id = format!("prov-{}", uuid::Uuid::new_v4().simple());
        let creds = StoredCredentials::OAuth {
            access_token: token,
            refresh_token: None,
            expires_at_epoch_secs: None,
            token_type: "Bearer".into(),
        };
        self.secrets.set_credentials(&provider_id, &creds)?;

        let result: Result<ProviderRecord, AppError> = async {
            let cfg = DropboxConfig::default();
            let backend = Arc::new(DropboxBackend::new(
                provider_id.clone(),
                cfg.clone(),
                self.clone(),
                self.http.clone(),
            ));
            use crate::filesystem::traits::StorageBackend;
            backend
                .list_dir("root", None, 1)
                .await
                .map_err(AppError::from)?;
            let profile = backend
                .fetch_user_email()
                .await
                .unwrap_or_else(|_| "Dropbox Account".into());
            let quota = backend.get_quota().await.ok();
            self.fs.register_backend(provider_id.clone(), backend)?;
            let now = chrono::Utc::now().to_rfc3339();
            let record = ProviderRecord {
                id: provider_id.clone(),
                provider_type: ProviderType::Dropbox.as_str().to_string(),
                display_name: display_name_override
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("Dropbox ({profile})")),
                account_identifier: profile,
                connection_status: "connected".into(),
                root_identifier: "root".into(),
                config_json: serde_json::to_string(&cfg)
                    .map_err(|e| AppError::Database(e.to_string()))?,
                total_bytes: quota.as_ref().and_then(|q| q.total_bytes.map(|v| v as i64)),
                used_bytes: quota.as_ref().and_then(|q| q.used_bytes.map(|v| v as i64)),
                created_at: now.clone(),
                updated_at: now,
            };
            self.db.upsert_provider(&record)?;
            Ok(record)
        }
        .await;

        if result.is_err() {
            let _ = self.fs.unregister_backend(&provider_id);
            let _ = self.secrets.delete_credentials(&provider_id);
        }
        result
    }

    pub async fn connect_oauth_interactive(
        self: &Arc<Self>,
        provider_type: ProviderType,
        client_id_override: Option<String>,
        client_secret_override: Option<String>,
        display_name_override: Option<String>,
    ) -> Result<ProviderRecord, AppError> {
        let settings = self.db.get_settings()?;
        let (client_id, client_secret) = match provider_type {
            ProviderType::GoogleDrive => (
                client_id_override
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| settings.google_client_id.clone())
                    .or_else(|| std::env::var("ZERODISK_GOOGLE_CLIENT_ID").ok())
                    .or_else(|| option_env!("ZERODISK_GOOGLE_CLIENT_ID").map(str::to_string))
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        AppError::Invalid(
                            "Google Drive desktop OAuth ID is not bundled in this build. Use WebDAV or Open Google Drive Desktop Window (No API Key) — or add a custom OAuth Client ID under Advanced."
                                .into(),
                        )
                    })?,
                client_secret_override
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| settings.google_client_secret.clone())
                    .or_else(|| std::env::var("ZERODISK_GOOGLE_CLIENT_SECRET").ok())
                    .or_else(|| option_env!("ZERODISK_GOOGLE_CLIENT_SECRET").map(str::to_string)),
            ),
            ProviderType::OneDrive => (
                client_id_override
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| settings.onedrive_client_id.clone())
                    .or_else(|| std::env::var("ZERODISK_ONEDRIVE_CLIENT_ID").ok())
                    .or_else(|| option_env!("ZERODISK_ONEDRIVE_CLIENT_ID").map(str::to_string))
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        AppError::Invalid(
                            "OneDrive desktop OAuth ID is not bundled in this build. Use WebDAV or Open OneDrive Desktop Window (No API Key) — or add a custom OAuth Client ID under Advanced."
                                .into(),
                        )
                    })?,
                None,
            ),
            ProviderType::Dropbox => (
                client_id_override
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| settings.dropbox_client_id.clone())
                    .or_else(|| std::env::var("ZERODISK_DROPBOX_CLIENT_ID").ok())
                    .or_else(|| option_env!("ZERODISK_DROPBOX_CLIENT_ID").map(str::to_string))
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        AppError::Invalid(
                            "Dropbox OAuth App Key not configured yet. Save a Dropbox App Key once in Settings (redirect URI http://127.0.0.1:53682/oauth/callback) or paste a Dropbox Access Token."
                                .into(),
                        )
                    })?,
                client_secret_override.filter(|s| !s.trim().is_empty()),
            ),
            _ => {
                return Err(AppError::Unsupported(
                    "OAuth flow is only supported for Google Drive, OneDrive, and Dropbox.".into(),
                ));
            }
        };

        // Persist user-supplied OAuth Client ID once so subsequent sign-ins require zero key entry.
        if let Some(ref supplied) = client_id_override.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let mut next_settings = settings.clone();
            let mut changed = false;
            match provider_type {
                ProviderType::GoogleDrive if next_settings.google_client_id.as_deref() != Some(*supplied) => {
                    next_settings.google_client_id = Some((*supplied).to_string());
                    changed = true;
                }
                ProviderType::OneDrive if next_settings.onedrive_client_id.as_deref() != Some(*supplied) => {
                    next_settings.onedrive_client_id = Some((*supplied).to_string());
                    changed = true;
                }
                ProviderType::Dropbox if next_settings.dropbox_client_id.as_deref() != Some(*supplied) => {
                    next_settings.dropbox_client_id = Some((*supplied).to_string());
                    changed = true;
                }
                _ => {}
            }
            if changed {
                let _ = self.db.save_settings(&next_settings);
            }
        }

        let (listener, port) = bind_oauth_listener(provider_type).await?;
        let redirect_uri = format!("http://127.0.0.1:{port}/oauth/callback");
        let pkce = generate_pkce();
        let state = uuid::Uuid::new_v4().simple().to_string();

        let mut auth_url = match provider_type {
            ProviderType::GoogleDrive => Url::parse(GOOGLE_AUTH_URL).unwrap(),
            ProviderType::OneDrive => Url::parse(ONEDRIVE_AUTH_URL).unwrap(),
            ProviderType::Dropbox => Url::parse(DROPBOX_AUTH_URL).unwrap(),
            _ => unreachable!(),
        };

        {
            let mut pairs = auth_url.query_pairs_mut();
            pairs.append_pair("client_id", client_id.trim());
            pairs.append_pair("redirect_uri", &redirect_uri);
            pairs.append_pair("response_type", "code");
            pairs.append_pair("code_challenge", &pkce.challenge);
            pairs.append_pair("code_challenge_method", "S256");
            pairs.append_pair("state", &state);
            match provider_type {
                ProviderType::GoogleDrive => {
                    pairs.append_pair("scope", GOOGLE_SCOPES);
                    pairs.append_pair("access_type", "offline");
                    pairs.append_pair("prompt", "consent");
                }
                ProviderType::OneDrive => {
                    pairs.append_pair("scope", ONEDRIVE_SCOPES);
                }
                ProviderType::Dropbox => {
                    pairs.append_pair("token_access_type", "offline");
                }
                _ => {}
            }
        }

        let validated_url = validate_oauth_authorize_url(auth_url.as_str())?;
        open::that(validated_url.as_str())
            .map_err(|e| AppError::Network(format!("failed to open system browser: {e}")))?;

        let code = wait_for_oauth_callback(listener, &state).await?;
        let token_url = match provider_type {
            ProviderType::GoogleDrive => GOOGLE_TOKEN_URL,
            ProviderType::OneDrive => ONEDRIVE_TOKEN_URL,
            ProviderType::Dropbox => DROPBOX_TOKEN_URL,
            _ => unreachable!(),
        };

        let mut form = vec![
            ("grant_type", "authorization_code".to_string()),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("client_id", client_id.trim().to_string()),
            ("code_verifier", pkce.verifier),
        ];
        if let Some(ref secret) = client_secret {
            form.push(("client_secret", secret.clone()));
        }

        let token_resp = self
            .http
            .post(token_url)
            .form(&form)
            .send()
            .await
            .map_err(|e| AppError::Network(format!("OAuth token exchange failed: {e}")))?;

        if !token_resp.status().is_success() {
            let status = token_resp.status();
            return Err(AppError::Unauthorized(format!(
                "OAuth token exchange failed with HTTP {status}."
            )));
        }

        let tokens: TokenEndpointResponse = token_resp
            .json()
            .await
            .map_err(|e| AppError::Network(format!("invalid OAuth token response: {e}")))?;

        let expires_at = tokens
            .expires_in
            .map(|secs| chrono::Utc::now().timestamp() + secs.max(30));
        let creds = StoredCredentials::OAuth {
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at_epoch_secs: expires_at,
            token_type: tokens.token_type.unwrap_or_else(|| "Bearer".into()),
        };

        let provider_id = format!("prov-{}", uuid::Uuid::new_v4().simple());
        self.secrets.set_credentials(&provider_id, &creds)?;

        let result: Result<ProviderRecord, AppError> = async {
            let (account_identifier, default_label, config_json, total_bytes, used_bytes) =
                match provider_type {
                    ProviderType::GoogleDrive => {
                        let cfg = GoogleDriveConfig {
                            client_id: client_id.trim().to_string(),
                            client_secret: client_secret.clone(),
                            ..GoogleDriveConfig::default()
                        };
                        let backend = Arc::new(GoogleDriveBackend::new(
                            provider_id.clone(),
                            cfg.clone(),
                            self.clone(),
                            self.http.clone(),
                        ));
                        use crate::filesystem::traits::StorageBackend;
                        backend
                            .list_dir("root", None, 1)
                            .await
                            .map_err(AppError::from)?;
                        let profile = backend
                            .fetch_user_email()
                            .await
                            .unwrap_or_else(|_| "Dropbox Account".into());
                        let quota = backend.get_quota().await.ok();
                        self.fs.register_backend(provider_id.clone(), backend)?;
                        (
                            profile.clone(),
                            format!("Google Drive ({profile})"),
                            serde_json::to_string(&cfg)
                                .map_err(|e| AppError::Database(e.to_string()))?,
                            quota.as_ref().and_then(|q| q.total_bytes.map(|v| v as i64)),
                            quota.as_ref().and_then(|q| q.used_bytes.map(|v| v as i64)),
                        )
                    }
                    ProviderType::OneDrive => {
                        let cfg = OneDriveConfig {
                            client_id: client_id.trim().to_string(),
                            ..OneDriveConfig::default()
                        };
                        let backend = Arc::new(OneDriveBackend::new(
                            provider_id.clone(),
                            cfg.clone(),
                            self.clone(),
                            self.http.clone(),
                        ));
                        let profile = backend.fetch_user_principal().await?;
                        use crate::filesystem::traits::StorageBackend;
                        let quota = backend.get_quota().await.ok();
                        self.fs.register_backend(provider_id.clone(), backend)?;
                        (
                            profile.clone(),
                            format!("OneDrive ({profile})"),
                            serde_json::to_string(&cfg)
                                .map_err(|e| AppError::Database(e.to_string()))?,
                            quota.as_ref().and_then(|q| q.total_bytes.map(|v| v as i64)),
                            quota.as_ref().and_then(|q| q.used_bytes.map(|v| v as i64)),
                        )
                    }
                    ProviderType::Dropbox => {
                        let cfg = DropboxConfig {
                            client_id: client_id.trim().to_string(),
                            client_secret: client_secret.clone(),
                        };
                        let backend = Arc::new(DropboxBackend::new(
                            provider_id.clone(),
                            cfg.clone(),
                            self.clone(),
                            self.http.clone(),
                        ));
                        use crate::filesystem::traits::StorageBackend;
                        backend
                            .list_dir("root", None, 1)
                            .await
                            .map_err(AppError::from)?;
                        let profile = backend
                            .fetch_user_email()
                            .await
                            .unwrap_or_else(|_| "Dropbox Account".into());
                        let quota = backend.get_quota().await.ok();
                        self.fs.register_backend(provider_id.clone(), backend)?;
                        (
                            profile.clone(),
                            format!("Dropbox ({profile})"),
                            serde_json::to_string(&cfg)
                                .map_err(|e| AppError::Database(e.to_string()))?,
                            quota.as_ref().and_then(|q| q.total_bytes.map(|v| v as i64)),
                            quota.as_ref().and_then(|q| q.used_bytes.map(|v| v as i64)),
                        )
                    }
                    _ => unreachable!(),
                };

            let now = chrono::Utc::now().to_rfc3339();
            let record = ProviderRecord {
                id: provider_id.clone(),
                provider_type: provider_type.as_str().to_string(),
                display_name: display_name_override
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(default_label),
                account_identifier,
                connection_status: "connected".into(),
                root_identifier: "root".into(),
                config_json,
                total_bytes,
                used_bytes,
                created_at: now.clone(),
                updated_at: now,
            };
            self.db.upsert_provider(&record)?;
            Ok(record)
        }
        .await;

        if result.is_err() {
            let _ = self.fs.unregister_backend(&provider_id);
            let _ = self.secrets.delete_credentials(&provider_id);
        }
        result
    }

    pub async fn get_valid_access_token(
        &self,
        provider_id: &str,
        token_url: &str,
        client_id: &str,
        client_secret: Option<&str>,
    ) -> Result<String, AppError> {
        let creds = self
            .secrets
            .get_credentials(provider_id)?
            .ok_or_else(|| AppError::Unauthorized("Provider credentials are missing.".into()))?;

        match creds {
            StoredCredentials::OAuth {
                access_token,
                expires_at_epoch_secs,
                ..
            } => {
                let now = chrono::Utc::now().timestamp();
                if expires_at_epoch_secs.is_none_or(|exp| exp - now > 60) {
                    return Ok(access_token);
                }
                self.refresh_oauth_token(provider_id, token_url, client_id, client_secret)
                    .await
            }
            StoredCredentials::Basic { .. } => Err(AppError::Invalid(
                "Basic credentials do not issue OAuth tokens.".into(),
            )),
        }
    }

    pub async fn refresh_oauth_token(
        &self,
        provider_id: &str,
        token_url: &str,
        client_id: &str,
        client_secret: Option<&str>,
    ) -> Result<String, AppError> {
        let lock = {
            let mut map = self.refresh_locks.lock().map_err(|_| AppError::Lock)?;
            map.entry(provider_id.to_string())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let _guard = lock.lock().await;

        let creds = self
            .secrets
            .get_credentials(provider_id)?
            .ok_or_else(|| AppError::Unauthorized("Provider credentials are missing.".into()))?;

        let (refresh_token, existing_type) = match creds {
            StoredCredentials::OAuth {
                access_token,
                refresh_token,
                expires_at_epoch_secs,
                token_type,
            } => {
                let now = chrono::Utc::now().timestamp();
                if expires_at_epoch_secs.is_some_and(|exp| exp - now > 120) {
                    return Ok(access_token);
                }
                (
                    refresh_token.ok_or_else(|| {
                        let _ = self.db.update_provider_status_and_quota(
                            provider_id,
                            "reauth_required",
                            None,
                            None,
                        );
                        AppError::Unauthorized(
                            "OAuth session expired and no refresh token is available.".into(),
                        )
                    })?,
                    token_type,
                )
            }
            StoredCredentials::Basic { .. } => {
                return Err(AppError::Invalid("Not an OAuth provider.".into()));
            }
        };

        let mut form = vec![
            ("grant_type", "refresh_token".to_string()),
            ("refresh_token", refresh_token.clone()),
            ("client_id", client_id.to_string()),
        ];
        if let Some(secret) = client_secret {
            form.push(("client_secret", secret.to_string()));
        }

        let resp = self
            .http
            .post(token_url)
            .form(&form)
            .send()
            .await
            .map_err(|e| AppError::Network(format!("token refresh failed: {e}")))?;

        if !resp.status().is_success() {
            let _ = self.db.update_provider_status_and_quota(
                provider_id,
                "reauth_required",
                None,
                None,
            );
            return Err(AppError::Unauthorized(
                "OAuth token refresh rejected by provider. Please reconnect the account.".into(),
            ));
        }

        let refreshed: TokenEndpointResponse = resp
            .json()
            .await
            .map_err(|e| AppError::Network(format!("invalid token refresh payload: {e}")))?;

        let new_access = refreshed.access_token;
        let updated = StoredCredentials::OAuth {
            access_token: new_access.clone(),
            refresh_token: refreshed.refresh_token.or(Some(refresh_token)),
            expires_at_epoch_secs: refreshed
                .expires_in
                .map(|s| chrono::Utc::now().timestamp() + s.max(30)),
            token_type: refreshed.token_type.unwrap_or(existing_type),
        };
        self.secrets.set_credentials(provider_id, &updated)?;
        let _ = self
            .db
            .update_provider_status_and_quota(provider_id, "connected", None, None);
        Ok(new_access)
    }

    pub async fn disconnect_provider(&self, provider_id: &str) -> Result<(), AppError> {
        if let Some(record) = self.db.get_provider(provider_id)? {
            if record.provider_type == "google_drive" {
                if let Ok(Some(StoredCredentials::OAuth {
                    access_token,
                    refresh_token,
                    ..
                })) = self.secrets.get_credentials(provider_id)
                {
                    let token_to_revoke = refresh_token.unwrap_or(access_token);
                    let _ = self
                        .http
                        .post(GOOGLE_REVOKE_URL)
                        .form(&[("token", token_to_revoke)])
                        .send()
                        .await;
                }
            }
        }
        self.fs.unregister_backend(provider_id)?;
        self.secrets.delete_credentials(provider_id)?;
        self.db.delete_provider(provider_id)?;
        Ok(())
    }
}

async fn wait_for_oauth_callback(
    listener: TcpListener,
    expected_state: &str,
) -> Result<String, AppError> {
    let deadline = Duration::from_secs(180);
    let (mut socket, _) = tokio::time::timeout(deadline, listener.accept())
        .await
        .map_err(|_| AppError::Network("OAuth sign-in timed out after 3 minutes.".into()))?
        .map_err(|e| AppError::Network(e.to_string()))?;

    let mut buf = [0u8; 8192];
    let n = socket
        .read(&mut buf)
        .await
        .map_err(|e| AppError::Network(e.to_string()))?;
    let req_text = String::from_utf8_lossy(&buf[..n]);
    let first_line = req_text.lines().next().unwrap_or_default();
    let path_and_query = first_line.split_whitespace().nth(1).unwrap_or("/");

    let parsed = Url::parse(&format!("http://127.0.0.1{path_and_query}"))
        .map_err(|e| AppError::Security(format!("malformed OAuth callback request: {e}")))?;

    let mut code = None;
    let mut state = None;
    let mut oauth_error = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => oauth_error = Some(v.into_owned()),
            _ => {}
        }
    }

    let ok = state.as_deref() == Some(expected_state) && code.is_some() && oauth_error.is_none();
    let body = if ok {
        "<!doctype html><html><body style='font-family:sans-serif;background:#09090b;color:#f4f4f5;padding:32px'><h2>ZeroDisk Connected</h2><p>Authorization complete. You may close this window and return to ZeroDisk.</p></body></html>"
    } else {
        "<!doctype html><html><body style='font-family:sans-serif;background:#09090b;color:#f4f4f5;padding:32px'><h2>Authorization Failed</h2><p>State validation or authorization failed. Return to ZeroDisk and try again.</p></body></html>"
    };
    let response = format!(
        "HTTP/1.1 {} OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        if ok { 200 } else { 400 },
        body.len(),
        body
    );
    let _ = socket.write_all(response.as_bytes()).await;
    let _ = socket.shutdown().await;

    if let Some(err) = oauth_error {
        return Err(AppError::Unauthorized(format!(
            "OAuth provider denied authorization: {err}"
        )));
    }
    if state.as_deref() != Some(expected_state) {
        return Err(AppError::Security(
            "OAuth callback state mismatch. Connection rejected.".into(),
        ));
    }
    code.ok_or_else(|| AppError::Unauthorized("OAuth callback missing authorization code.".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::keyring_store::MemorySecretStore;

    #[test]
    fn pkce_challenge_and_oauth_url_allowlist_work() {
        let pkce = generate_pkce();
        assert!(pkce.verifier.len() >= 43);
        assert_ne!(pkce.verifier, pkce.challenge);

        assert!(validate_oauth_authorize_url("https://accounts.google.com/o/oauth2/v2/auth").is_ok());
        assert!(
            validate_oauth_authorize_url("https://login.microsoftonline.com/common/oauth2/v2.0/authorize").is_ok()
        );
        assert!(validate_oauth_authorize_url("https://www.dropbox.com/oauth2/authorize").is_ok());
        assert!(validate_oauth_authorize_url("http://accounts.google.com/auth").is_err());
        assert!(validate_oauth_authorize_url("https://evil.example.com/auth").is_err());
    }

    #[tokio::test]
    async fn dropbox_uses_deterministic_loopback_port() {
        let (_listener, port) = bind_oauth_listener(ProviderType::Dropbox).await.unwrap();
        assert!(DROPBOX_LOOPBACK_PORTS.contains(&port));
    }

    #[tokio::test]
    async fn refreshes_expired_oauth_token_with_local_token_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = sock.read(&mut buf).await;
            let body = r#"{"access_token":"fresh-access-123","expires_in":3600,"token_type":"Bearer"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        });

        let db = Arc::new(Database::open_in_memory().unwrap());
        let secrets = Arc::new(MemorySecretStore::default());
        let fs = Arc::new(FilesystemService::new(db.clone()));
        let auth = AuthManager::new(db, secrets.clone(), fs).unwrap();

        secrets
            .set_credentials(
                "prov-oauth",
                &StoredCredentials::OAuth {
                    access_token: "stale-token".into(),
                    refresh_token: Some("refresh-xyz".into()),
                    expires_at_epoch_secs: Some(1),
                    token_type: "Bearer".into(),
                },
            )
            .unwrap();

        let token = auth
            .get_valid_access_token(
                "prov-oauth",
                &format!("http://{addr}/token"),
                "client-1",
                None,
            )
            .await
            .unwrap();
        assert_eq!(token, "fresh-access-123");
    }
}
