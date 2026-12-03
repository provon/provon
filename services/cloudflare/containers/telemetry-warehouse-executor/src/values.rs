use serde_json::Value;

pub(crate) fn json_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(value)) => Some(value.clone()),
        Some(Value::Array(values)) => Some(
            serde_json::to_string(&values.iter().filter_map(Value::as_str).collect::<Vec<_>>())
                .unwrap_or_else(|_| "[]".to_string()),
        ),
        Some(Value::Null) | None => None,
        Some(value) => Some(value.to_string()),
    }
}

pub(crate) fn json_i64(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| value.as_u64().and_then(|value| i64::try_from(value).ok()))
}

pub(crate) fn json_f64(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_i64().map(|value| value as f64))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn json_string_preserves_strings_and_serializes_string_arrays_only() {
        assert_eq!(
            json_string(Some(&Value::from("plain"))),
            Some("plain".to_string())
        );
        assert_eq!(
            json_string(Some(&json!(["a", 1, "b", null]))),
            Some(r#"["a","b"]"#.to_string())
        );
        assert_eq!(json_string(Some(&Value::Null)), None);
    }

    #[test]
    fn numeric_helpers_accept_safe_integer_shapes() {
        assert_eq!(json_i64(&Value::from(42)), Some(42));
        assert_eq!(json_i64(&json!(u64::MAX)), None);
        assert_eq!(json_f64(&Value::from(42)), Some(42.0));
        assert_eq!(json_f64(&Value::from(1.25)), Some(1.25));
    }
}
