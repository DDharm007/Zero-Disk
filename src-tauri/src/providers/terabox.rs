use crate::providers::ProviderCatalogEntry;

#[allow(dead_code)]
pub fn terabox_catalog_entry() -> ProviderCatalogEntry {
    ProviderCatalogEntry {
        provider_type: "terabox".into(),
        display_name: "TeraBox".into(),
        auth_kind: "unavailable".into(),
        available: false,
        status_note: "Unavailable: TeraBox does not provide a public, officially supported third-party OAuth REST API for desktop file managers. ZeroDisk will not use reverse-engineered endpoints or browser cookie extraction."
            .into(),
    }
}
