use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::auth::AuthManager;
use crate::database::Database;
use crate::filesystem::service::FilesystemService;
use crate::identity::TerminalIdentity;
use crate::partitions::PartitionManager;

pub struct AppState {
    pub data_dir: PathBuf,
    pub db: Arc<Database>,
    pub fs: Arc<FilesystemService>,
    pub auth: Arc<AuthManager>,
    pub partitions: Arc<PartitionManager>,
    pub identity: Mutex<TerminalIdentity>,
}
