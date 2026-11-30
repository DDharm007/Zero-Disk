pub mod dropbox;
pub mod google_drive;
pub mod onedrive;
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
    vec![ProviderCatalogEntry {
        provider_type: "webdav".into(),
        display_name: "WebDAV (Nextcloud & Koofr)".into(),
        auth_kind: "basic_https".into(),
        available: true,
        status_note: "Zero API keys required. Connect Nextcloud or Koofr natively over HTTPS WebDAV with real-time Explorer and Commit Agent sync."
            .into(),
    }]
}
