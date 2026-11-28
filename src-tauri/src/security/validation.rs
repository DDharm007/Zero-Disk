use std::net::IpAddr;

use url::Url;

use crate::errors::AppError;

pub fn validate_resource_id(id: &str, field_name: &str) -> Result<String, AppError> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return Err(AppError::Invalid(format!(
            "{field_name} must be between 1 and 1024 characters."
        )));
    }
    if trimmed.contains('\0') || trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Security(format!(
            "{field_name} contains disallowed control characters."
        )));
    }
    if trimmed.split(['/', '\\']).any(|seg| seg == "..") {
        return Err(AppError::Security(format!(
            "{field_name} contains disallowed path traversal segments."
        )));
    }
    Ok(trimmed.to_string())
}

pub fn validate_remote_webdav_url(raw_url: &str) -> Result<Url, AppError> {
    let mut parsed = Url::parse(raw_url.trim())
        .map_err(|e| AppError::Invalid(format!("Invalid WebDAV URL: {e}")))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::Invalid("WebDAV URL must include a host.".into()))?;

    let is_loopback = host.eq_ignore_ascii_case("localhost")
        || host == "127.0.0.1"
        || host == "::1"
        || host == "[::1]";

    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_loopback) {
        return Err(AppError::Security(
            "WebDAV connections must use HTTPS (HTTP is allowed only for localhost loopback)."
                .into(),
        ));
    }

    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        if !ip.is_loopback() && is_link_local_or_unspecified(&ip) {
            return Err(AppError::Security(
                "Blocked connection to link-local or unspecified metadata IP address.".into(),
            ));
        }
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);
    }
    Ok(parsed)
}

fn is_link_local_or_unspecified(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_link_local() || v4.is_unspecified() || v4.is_multicast(),
        IpAddr::V6(v6) => {
            v6.is_unspecified()
                || v6.is_multicast()
                || ((v6.segments()[0] & 0xffc0) == 0xfe80)
        }
    }
}

#[allow(dead_code)]
pub fn redact_header_value<'a>(header_name: &str, value: &'a str) -> &'a str {
    let lower = header_name.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "authorization" | "proxy-authorization" | "cookie" | "set-cookie" | "x-auth-token"
    ) {
        "[REDACTED]"
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{AuthManager, validate_oauth_authorize_url};
    use crate::database::Database;
    use crate::database::repositories::{PartitionRecord, TransferJobRecord};
    use crate::filesystem::service::{FilesystemService, validate_item_name};
    use crate::providers::webdav::WebDavConfig;
    use crate::security::keyring_store::{MemorySecretStore, SecretStore, StoredCredentials};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn blocks_malicious_filenames_path_traversal_ssrf_and_redacts_headers() {
        assert!(validate_item_name("../evil.txt").is_err());
        assert!(validate_item_name("dir/sub").is_err());
        assert!(validate_item_name("bad\0name").is_err());
        assert!(validate_item_name("bad\nname").is_err());

        assert!(validate_resource_id("../../etc/passwd", "itemId").is_err());
        assert!(validate_resource_id("valid-id_123", "itemId").is_ok());

        assert!(validate_remote_webdav_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_remote_webdav_url("https://169.254.169.254/dav").is_err());
        assert!(validate_remote_webdav_url("http://remote.example.com/dav").is_err());
        assert!(validate_remote_webdav_url("https://remote.example.com/dav").is_ok());

        assert_eq!(redact_header_value("Authorization", "Bearer secret"), "[REDACTED]");
        assert_eq!(redact_header_value("Content-Type", "application/json"), "application/json");
        assert!(validate_oauth_authorize_url("https://phishing.example.com/auth").is_err());
        assert!(WebDavConfig::validated("http://evil.com/dav".into()).is_err());
    }

    #[tokio::test]
    async fn handles_expired_credentials_malformed_json_readonly_and_crash_recovery() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let _ = sock.read(&mut buf).await;
            let body = "{not valid json";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = sock.write_all(resp.as_bytes()).await;
        });

        let db = Arc::new(Database::open_in_memory().unwrap());
        let secrets = Arc::new(MemorySecretStore::default());
        let fs = Arc::new(FilesystemService::new(db.clone()));
        let auth = AuthManager::new(db.clone(), secrets.clone(), fs.clone()).unwrap();
        secrets
            .set_credentials(
                "expired-1",
                &StoredCredentials::OAuth {
                    access_token: "old".into(),
                    refresh_token: Some("ref".into()),
                    expires_at_epoch_secs: Some(1),
                    token_type: "Bearer".into(),
                },
            )
            .unwrap();

        let err = auth
            .get_valid_access_token("expired-1", &format!("http://{addr}/tok"), "cid", None)
            .await
            .expect_err("malformed token JSON must fail safely");
        assert!(matches!(err, AppError::Network(_)));

        // Read-only enforcement & crash recovery
        let now = chrono::Utc::now().to_rfc3339();
        db.upsert_provider(&crate::database::repositories::ProviderRecord {
            id: "p1".into(),
            provider_type: "webdav".into(),
            display_name: "DAV".into(),
            account_identifier: "a@b".into(),
            connection_status: "connected".into(),
            root_identifier: "root".into(),
            config_json: "{}".into(),
            total_bytes: Some(1000),
            used_bytes: Some(0),
            created_at: now.clone(),
            updated_at: now.clone(),
        })
        .unwrap();
        db.create_partition(&PartitionRecord {
            id: "ro-1".into(),
            name: "Archive".into(),
            provider_id: "p1".into(),
            remote_root_id: "root".into(),
            remote_root_path: "/".into(),
            quota_bytes: 500,
            used_bytes: 0,
            reserved_bytes: 100,
            is_read_only: true,
            created_at: now.clone(),
            updated_at: now.clone(),
        })
        .unwrap();
        assert!(matches!(
            db.reserve_partition_quota("ro-1", 10),
            Err(AppError::ReadOnly(_))
        ));
        db.upsert_transfer_job(&TransferJobRecord {
            id: "crash-1".into(),
            job_kind: "upload".into(),
            source_provider_id: None,
            source_item_id: "x".into(),
            source_name: "x".into(),
            destination_provider_id: Some("p1".into()),
            destination_folder_id: "root".into(),
            destination_partition_id: Some("ro-1".into()),
            total_bytes: Some(100),
            transferred_bytes: 50,
            status: "Transferring".into(),
            error_details: None,
            source_checksum: None,
            destination_checksum: None,
            verification_note: None,
            resume_session_uri: None,
            created_at: now.clone(),
            updated_at: now,
            completed_at: None,
        })
        .unwrap();
        assert_eq!(db.recover_interrupted_state().unwrap(), 1);
        assert_eq!(db.get_partition("ro-1").unwrap().unwrap().reserved_bytes, 0);
    }
}
