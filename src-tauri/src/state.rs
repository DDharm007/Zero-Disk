use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::database::Database;
use crate::identity::TerminalIdentity;

pub struct AppState {
    pub data_dir: PathBuf,
    pub db: Arc<Database>,
    pub identity: Mutex<TerminalIdentity>,
}
