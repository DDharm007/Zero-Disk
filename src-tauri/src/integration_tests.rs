use std::sync::Arc;
use std::time::Instant;

use sha2::{Digest, Sha256};

use crate::database::repositories::ProviderRecord;
use crate::database::Database;
use crate::filesystem::mock_provider::InMemoryMockBackend;
use crate::filesystem::service::FilesystemService;
use crate::filesystem::traits::StorageBackend;
use crate::partitions::{CreatePartitionRequest, PartitionManager};
use crate::transfers::manager::TransferManager;

fn seed_provider_record(db: &Database, id: &str) {
    let now = chrono::Utc::now().to_rfc3339();
    db.upsert_provider(&ProviderRecord {
        id: id.into(),
        provider_type: "webdav".into(),
        display_name: id.into(),
        account_identifier: format!("{id}@zerodisk.test"),
        connection_status: "connected".into(),
        root_identifier: "root".into(),
        config_json: "{}".into(),
        total_bytes: Some(2 * 1024 * 1024 * 1024),
        used_bytes: Some(0),
        created_at: now.clone(),
        updated_at: now,
    })
    .unwrap();
}

async fn wait_for_terminal_state(db: &Database, job_id: &str) -> crate::database::repositories::TransferJobRecord {
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
        let job = db.get_transfer_job(job_id).unwrap().unwrap();
        if matches!(job.status.as_str(), "Completed" | "Failed" | "Cancelled") {
            return job;
        }
    }
}

#[tokio::test]
async fn matrix_multi_size_cross_provider_sha256_and_bounded_ram() {
    let db = Arc::new(Database::open_in_memory().unwrap());
    seed_provider_record(&db, "m-src");
    seed_provider_record(&db, "m-dst");

    let fs = Arc::new(FilesystemService::new(db.clone()));
    let src_backend = Arc::new(InMemoryMockBackend::new("m-src", 50));
    let dst_backend = Arc::new(InMemoryMockBackend::new("m-dst", 50));
    fs.register_backend("m-src".into(), src_backend.clone()).unwrap();
    fs.register_backend("m-dst".into(), dst_backend.clone()).unwrap();

    let ram_cap = 4 * 1024 * 1024;
    let partitions = Arc::new(PartitionManager::new(db.clone(), fs.clone()));
    let mgr = TransferManager::with_ram_budget(db.clone(), fs.clone(), partitions, ram_cap);

    let sizes: [(&str, usize); 4] = [
        ("1kb.bin", 1024),
        ("1mb.bin", 1024 * 1024),
        ("10mb.bin", 10 * 1024 * 1024),
        ("50mb.bin", 50 * 1024 * 1024),
    ];

    for (name, size) in sizes {
        let payload: Vec<u8> = (0..size).map(|i| ((i * 31 + 7) % 251) as u8).collect();
        let expected_sha = hex::encode(Sha256::digest(&payload));
        let src_file = src_backend.seed_file("root", name, payload, true);

        let started = Instant::now();
        let queued = mgr
            .enqueue_cross_provider(
                "m-src".into(),
                src_file.id.clone(),
                name.into(),
                None,
                "m-dst".into(),
                "root".into(),
                None,
                false,
            )
            .await
            .unwrap();

        let done = wait_for_terminal_state(&db, &queued.id).await;
        let elapsed = started.elapsed();
        assert_eq!(done.status, "Completed", "failed on {name}: {:?}", done.error_details);
        assert_eq!(done.source_checksum.as_deref(), Some(expected_sha.as_str()));
        assert!(
            mgr.peak_ram_bytes() <= ram_cap,
            "peak RAM {} exceeded cap {} on {name}",
            mgr.peak_ram_bytes(),
            ram_cap
        );
        eprintln!(
            "[M13 Benchmark] {name}: {} bytes in {:?}, peak RAM {} bytes",
            size,
            elapsed,
            mgr.peak_ram_bytes()
        );
    }

    let dst_items = dst_backend.list_dir("root", None, 20).await.unwrap().items;
    assert_eq!(dst_items.len(), 4);
    for (name, size) in sizes {
        let remote = dst_items.iter().find(|i| i.name == name).unwrap();
        let actual = dst_backend.read_range(&remote.id, 0, size).await.unwrap();
        let expected_sha = {
            let payload: Vec<u8> = (0..size).map(|i| ((i * 31 + 7) % 251) as u8).collect();
            hex::encode(Sha256::digest(&payload))
        };
        assert_eq!(hex::encode(Sha256::digest(&actual)), expected_sha);
    }
}

#[tokio::test]
async fn matrix_concurrent_transfers_partitions_readonly_and_upload_download_round_trip() {
    let temp_dir = std::env::temp_dir().join(format!("zerodisk-m13-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let db_path = temp_dir.join("zerodisk-m13.db");
    let db = Arc::new(Database::open(&db_path).unwrap());
    seed_provider_record(&db, "p-alpha");
    seed_provider_record(&db, "p-beta");

    let fs = Arc::new(FilesystemService::new(db.clone()));
    let alpha = Arc::new(InMemoryMockBackend::new("p-alpha", 50));
    let beta = Arc::new(InMemoryMockBackend::new("p-beta", 50));
    fs.register_backend("p-alpha".into(), alpha.clone()).unwrap();
    fs.register_backend("p-beta".into(), beta.clone()).unwrap();

    let ro_dir = beta.seed_dir("root", "ReadOnlyArchive");
    let rw_dir = beta.seed_dir("root", "Projects");

    let partitions = Arc::new(PartitionManager::new(db.clone(), fs.clone()));
    let ro_part = partitions
        .create_partition(CreatePartitionRequest {
            name: "ArchiveRO".into(),
            provider_id: "p-beta".into(),
            remote_root_id: ro_dir.id.clone(),
            remote_root_path: "/ReadOnlyArchive".into(),
            quota_bytes: 1024 * 1024,
            is_read_only: true,
        })
        .await
        .unwrap();

    let rw_part = partitions
        .create_partition(CreatePartitionRequest {
            name: "ProjectsRW".into(),
            provider_id: "p-beta".into(),
            remote_root_id: rw_dir.id.clone(),
            remote_root_path: "/Projects".into(),
            quota_bytes: 2 * 1024 * 1024,
            is_read_only: false,
        })
        .await
        .unwrap();

    // Read-only partition blocks remote folder creation
    assert!(fs
        .create_dir("p-beta", &ro_dir.id, "Blocked", Some(&ro_part.id))
        .await
        .is_err());

    let mgr = TransferManager::with_ram_budget(db.clone(), fs.clone(), partitions.clone(), 4 * 1024 * 1024);

    // 3 concurrent cross-provider transfers into rw_part
    let mut job_ids = Vec::new();
    for idx in 0..3 {
        let data = vec![(idx + 10) as u8; 64 * 1024];
        let f = alpha.seed_file("root", &format!("concurrent-{idx}.dat"), data, true);
        let j = mgr
            .enqueue_cross_provider(
                "p-alpha".into(),
                f.id,
                f.name,
                None,
                "p-beta".into(),
                rw_dir.id.clone(),
                Some(rw_part.id.clone()),
                false,
            )
            .await
            .unwrap();
        job_ids.push(j.id);
    }

    for jid in job_ids {
        let done = wait_for_terminal_state(&db, &jid).await;
        assert_eq!(done.status, "Completed", "{:?}", done.error_details);
    }
    let refreshed_part = db.get_partition(&rw_part.id).unwrap().unwrap();
    assert_eq!(refreshed_part.used_bytes, 3 * 64 * 1024);
    assert_eq!(refreshed_part.reserved_bytes, 0);

    // Local upload -> remote -> local download SHA-256 round trip
    let local_src = temp_dir.join("upload-source.bin");
    let local_payload: Vec<u8> = (0..(512 * 1024)).map(|i| (i % 199) as u8).collect();
    let expected_sha = hex::encode(Sha256::digest(&local_payload));
    std::fs::write(&local_src, &local_payload).unwrap();

    let uploaded = mgr
        .enqueue_upload_path(local_src, "p-alpha".into(), "root".into(), None)
        .await
        .unwrap();
    let up_done = wait_for_terminal_state(&db, &uploaded.id).await;
    assert_eq!(up_done.status, "Completed", "{:?}", up_done.error_details);

    let alpha_items = fs
        .list_dir_with_refresh("p-alpha", "root", None, None, 50, None, None, true)
        .await
        .unwrap()
        .items;
    let remote_up = alpha_items
        .iter()
        .find(|i| i.name == "upload-source.bin")
        .unwrap();

    let local_dst = temp_dir.join("downloaded-copy.bin");
    let dl = mgr
        .enqueue_download_path(
            "p-alpha".into(),
            remote_up.id.clone(),
            remote_up.name.clone(),
            local_dst.clone(),
        )
        .await
        .unwrap();
    let dl_done = wait_for_terminal_state(&db, &dl.id).await;
    assert_eq!(dl_done.status, "Completed", "{:?}", dl_done.error_details);

    let downloaded_bytes = std::fs::read(&local_dst).unwrap();
    assert_eq!(hex::encode(Sha256::digest(&downloaded_bytes)), expected_sha);

    // Verify metadata cache returns stale page before force_refresh, and fresh page after
    let _warm = fs
        .list_dir_with_refresh("p-alpha", "root", None, None, 50, None, None, false)
        .await
        .unwrap();
    let _late = alpha.seed_file("root", "arrived-later.txt", b"hello".to_vec(), true);
    let cached = fs
        .list_dir_with_refresh("p-alpha", "root", None, None, 50, None, None, false)
        .await
        .unwrap();
    assert!(
        cached.items.iter().all(|i| i.name != "arrived-later.txt"),
        "expected cached directory page before force_refresh"
    );
    let fresh = fs
        .list_dir_with_refresh("p-alpha", "root", None, None, 50, None, None, true)
        .await
        .unwrap();
    assert!(fresh.items.iter().any(|i| i.name == "arrived-later.txt"));

    // Verify SQLite checkpoint & DB size stays compact
    db.checkpoint().unwrap();
    let db_meta = std::fs::metadata(&db_path).unwrap();
    assert!(db_meta.len() < 2 * 1024 * 1024);
    drop(mgr);
    drop(partitions);
    drop(fs);
    drop(db);
    let _ = std::fs::remove_dir_all(&temp_dir);
}
