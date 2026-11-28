use serde::Serialize;

#[derive(Debug, thiserror::Error)]
#[allow(dead_code)]
pub enum AppError {
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Unauthorized(String),
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    QuotaExceeded(String),
    #[error("{0}")]
    ReadOnly(String),
    #[error("{0}")]
    RateLimited(String),
    #[error("{0}")]
    Unsupported(String),
    #[error("{0}")]
    Network(String),
    #[error("database error: {0}")]
    Database(String),
    #[error("security error: {0}")]
    Security(String),
    #[error("operation cancelled")]
    Cancelled,
    #[error("application state is unavailable")]
    Lock,
    #[error("storage error: {0}")]
    Io(#[from] std::io::Error),
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Invalid(_) => "invalid_input",
            Self::NotFound(_) => "not_found",
            Self::Unauthorized(_) => "unauthorized",
            Self::Forbidden(_) => "forbidden",
            Self::Conflict(_) => "conflict",
            Self::QuotaExceeded(_) => "quota_exceeded",
            Self::ReadOnly(_) => "read_only",
            Self::RateLimited(_) => "rate_limited",
            Self::Unsupported(_) => "unsupported",
            Self::Network(_) => "network_error",
            Self::Database(_) => "database_error",
            Self::Security(_) => "security_error",
            Self::Cancelled => "cancelled",
            Self::Lock => "state_lock",
            Self::Io(_) => "io_error",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SerializedAppError<'a> {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    category: Option<&'a str>,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let payload = SerializedAppError {
            code: self.code(),
            message: self.to_string(),
            category: Some("zerodisk"),
        };
        payload.serialize(serializer)
    }
}

#[cfg(test)]
mod tests {
    use super::AppError;

    #[test]
    fn app_error_serializes_with_code_and_message() {
        let err = AppError::QuotaExceeded("quota limit exceeded".into());
        let json = serde_json::to_value(&err).expect("serialize error");
        assert_eq!(json["code"], "quota_exceeded");
        assert_eq!(json["message"], "quota limit exceeded");
        assert_eq!(json["category"], "zerodisk");
    }
}
