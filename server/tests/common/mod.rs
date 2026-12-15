//! Shared by the tests that compare with recorded answers.

use serde_json::Value;

/// Same shape and text, and numbers equal to within rounding in the last digits.
pub fn same(path: &str, want: &Value, got: &Value) {
    match (want, got) {
        (Value::Number(a), Value::Number(b)) => {
            let (a, b) = (a.as_f64().unwrap_or(f64::NAN), b.as_f64().unwrap_or(f64::NAN));
            let room = 1e-9 * a.abs().max(b.abs()).max(1e-6);
            assert!((a - b).abs() <= room, "{path}: TypeScript says {a}, Rust says {b}");
        }
        (Value::Array(a), Value::Array(b)) => {
            assert_eq!(a.len(), b.len(), "{path}: different lengths\n{want}\n{got}");
            for (i, (a, b)) in a.iter().zip(b).enumerate() {
                same(&format!("{path}[{i}]"), a, b);
            }
        }
        (Value::Object(a), Value::Object(b)) => {
            assert!(a.keys().eq(b.keys()), "{path}: different fields\n{want}\n{got}");
            for (k, v) in a {
                same(&format!("{path}.{k}"), v, &b[k]);
            }
        }
        _ => assert_eq!(want, got, "{path}"),
    }
}
