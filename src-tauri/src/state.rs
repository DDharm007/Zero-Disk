use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::auth::AuthManager;
use crate::commits::CommitAgent;
use crate::database::Database;
use crate::filesystem::service::FilesystemService;
use crate::identity::TerminalIdentity;
use crate::partitions::PartitionManager;
use crate::transfers::manager::TransferManager;

pub struct AppState {
    pub data_dir: PathBuf,
    pub db: Arc<Database>,
    pub fs: Arc<FilesystemService>,
    pub auth: Arc<AuthManager>,
    pub commits: Arc<CommitAgent>,
    pub partitions: Arc<PartitionManager>,
    pub transfers: Arc<TransferManager>,
    pub identity: Mutex<TerminalIdentity>,
}
