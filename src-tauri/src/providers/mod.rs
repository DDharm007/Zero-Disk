pub mod dropbox;
pub mod google_drive;
pub mod onedrive;
pub mod portal_drive;
pub mod terabox;
pub mod webdav;

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCatalogEntry {
    pub provider_type: String,
    pub display_name: String,
    pub auth_kind: String,
    pub available: bool,
    pub status_note: String,
}

pub fn provider_catalog() -> Vec<ProviderCatalogEntry> {
    vec![
        ProviderCatalogEntry {
            provider_type: "google_drive".into(),
            display_name: "Google Drive".into(),
            auth_kind: "oauth2_pkce".into(),
            available: true,
            status_note: "Official Google Drive API v3 (My Drive, Shared Drives, Workspace exports)."
                .into(),
        },
        ProviderCatalogEntry {
            provider_type: "onedrive".into(),
            display_name: "Microsoft OneDrive".into(),
            auth_kind: "oauth2_pkce".into(),
            available: true,
            status_note: "Official Microsoft Graph v1.0 (My Files, Shared, resumable sessions)."
                .into(),
        },
        ProviderCatalogEntry {
            provider_type: "dropbox".into(),
            display_name: "Dropbox".into(),
            auth_kind: "oauth2_pkce".into(),
            available: true,
            status_note: "Mount Dropbox as a native drive with folder creation, uploads, and editing."
                .into(),
        },
        ProviderCatalogEntry {
            provider_type: "webdav".into(),
            display_name: "WebDAV".into(),
            auth_kind: "basic_https".into(),
            available: true,
            status_note: "RFC 4918 WebDAV over HTTPS (PROPFIND, GET Range, PUT, MKCOL, MOVE, COPY)."
                .into(),
        },
        terabox::terabox_catalog_entry(),
    ]
}
