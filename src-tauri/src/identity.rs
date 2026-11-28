use serde::{Deserialize, Serialize};
use std::path::Path;

pub const IDENTITY_FILE: &str = "identity.json";
const DEFAULT_DISPLAY_NAME: &str = "This computer";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalIdentity {
    pub terminal_id: String,
    pub display_name: String,
}

pub fn generate_terminal_id() -> String {
    let compact = uuid::Uuid::new_v4().simple().to_string();
    format!("ZD-TERM-{}", compact[..8].to_uppercase())
}

pub fn is_valid_terminal_id(id: &str) -> bool {
    let Some(suffix) = id.strip_prefix("ZD-TERM-") else {
        return false;
    };
    suffix.len() == 8
        && suffix
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase())
}

pub fn validate_display_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    let length = trimmed.chars().count();
    if length == 0 || length > 64 {
        return Err("Display name must be between 1 and 64 characters.".into());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Display name cannot contain control characters.".into());
    }
    Ok(trimmed.to_string())
}

pub fn load_or_create(data_dir: &Path) -> std::io::Result<TerminalIdentity> {
    let path = data_dir.join(IDENTITY_FILE);
    if path.exists() {
        let raw = std::fs::read_to_string(&path)?;
        let identity: TerminalIdentity = serde_json::from_str(&raw)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
        if !is_valid_terminal_id(&identity.terminal_id) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "stored installation identifier is invalid",
            ));
        }
        validate_display_name(&identity.display_name).map_err(|error| {
            std::io::Error::new(std::io::ErrorKind::InvalidData, error)
        })?;
        return Ok(identity);
    }

    let identity = TerminalIdentity {
        terminal_id: generate_terminal_id(),
        display_name: DEFAULT_DISPLAY_NAME.to_string(),
    };
    save(data_dir, &identity)?;
    Ok(identity)
}

pub fn save(data_dir: &Path, identity: &TerminalIdentity) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    let json = serde_json::to_string_pretty(identity)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    let path = data_dir.join(IDENTITY_FILE);
    let temporary = data_dir.join("identity.json.tmp");
    std::fs::write(&temporary, json)?;
    if path.exists() {
        std::fs::remove_file(&path)?;
    }
    std::fs::rename(temporary, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_ids_match_the_installation_format() {
        let id = generate_terminal_id();
        assert!(is_valid_terminal_id(&id));
    }

    #[test]
    fn identity_is_created_once_and_kept_across_reloads() {
        let dir = std::env::temp_dir().join(format!(
            "zerodisk-identity-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let created = load_or_create(&dir).expect("create identity");
        let reloaded = load_or_create(&dir).expect("reload identity");
        assert_eq!(created, reloaded);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn display_name_rejects_blank_and_control_characters() {
        assert!(validate_display_name("   ").is_err());
        assert!(validate_display_name("Office\nPC").is_err());
        assert_eq!(validate_display_name("  Desk  ").unwrap(), "Desk");
    }
}
