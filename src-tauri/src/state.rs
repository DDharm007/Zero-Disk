use std::path::PathBuf;
use std::sync::Mutex;

use crate::identity::TerminalIdentity;

pub struct AppState {
    pub data_dir: PathBuf,
    pub identity: Mutex<TerminalIdentity>,
}
