use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use bytes::Bytes;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc};

use crate::errors::AppError;

pub struct RamBudget {
    capacity_bytes: usize,
    semaphore: Arc<Semaphore>,
    current_in_flight: Arc<AtomicUsize>,
    peak_in_flight: Arc<AtomicUsize>,
}

pub struct BufferedChunk {
    pub data: Bytes,
    _permit: OwnedSemaphorePermit,
    in_flight: Arc<AtomicUsize>,
    charged_bytes: usize,
}

impl Drop for BufferedChunk {
    fn drop(&mut self) {
        self.in_flight.fetch_sub(self.charged_bytes, Ordering::SeqCst);
    }
}

impl RamBudget {
    pub fn new(capacity_bytes: usize) -> Self {
        let cap = capacity_bytes.max(64 * 1024);
        Self {
            capacity_bytes: cap,
            semaphore: Arc::new(Semaphore::new(cap)),
            current_in_flight: Arc::new(AtomicUsize::new(0)),
            peak_in_flight: Arc::new(AtomicUsize::new(0)),
        }
    }

    pub fn capacity_bytes(&self) -> usize {
        self.capacity_bytes
    }

    #[allow(dead_code)]
    pub fn current_in_flight_bytes(&self) -> usize {
        self.current_in_flight.load(Ordering::SeqCst)
    }

    #[allow(dead_code)]
    pub fn peak_in_flight_bytes(&self) -> usize {
        self.peak_in_flight.load(Ordering::SeqCst)
    }

    pub async fn allocate_chunk(&self, data: Bytes) -> Result<BufferedChunk, AppError> {
        let len = data.len().max(1);
        let permit_count = len.min(self.capacity_bytes) as u32;
        let permit = self
            .semaphore
            .clone()
            .acquire_many_owned(permit_count)
            .await
            .map_err(|_| AppError::Cancelled)?;

        let charge = permit_count as usize;
        let now = self.current_in_flight.fetch_add(charge, Ordering::SeqCst) + charge;
        let mut prev_peak = self.peak_in_flight.load(Ordering::SeqCst);
        while now > prev_peak {
            match self.peak_in_flight.compare_exchange_weak(
                prev_peak,
                now,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => break,
                Err(actual) => prev_peak = actual,
            }
        }

        Ok(BufferedChunk {
            data,
            _permit: permit,
            in_flight: self.current_in_flight.clone(),
            charged_bytes: charge,
        })
    }
}

pub fn create_bounded_channel(slots: usize) -> (mpsc::Sender<BufferedChunk>, mpsc::Receiver<BufferedChunk>) {
    mpsc::channel(slots.max(1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn enforces_strict_memory_cap_and_backpressure_for_10mb_stream() {
        let budget = Arc::new(RamBudget::new(2 * 1024 * 1024));
        let (tx, mut rx) = create_bounded_channel(2);

        let prod_budget = budget.clone();
        let producer = tokio::spawn(async move {
            for _ in 0..20 {
                let chunk = Bytes::from(vec![0xABu8; 512 * 1024]);
                let buffered = prod_budget.allocate_chunk(chunk).await.unwrap();
                tx.send(buffered).await.unwrap();
            }
        });

        let mut received = 0usize;
        while let Some(chunk) = rx.recv().await {
            tokio::time::sleep(Duration::from_millis(3)).await;
            received += chunk.data.len();
            drop(chunk);
        }

        producer.await.unwrap();
        assert_eq!(received, 10 * 1024 * 1024);
        assert!(budget.peak_in_flight_bytes() <= 2 * 1024 * 1024);
        assert_eq!(budget.current_in_flight_bytes(), 0);
    }
}
