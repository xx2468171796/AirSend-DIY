//! Native TLS 1.3 HTTP + OIDC PKCE S256 helpers for Bastion (`baolei`) integration (`baolei_http.rs`).
//!
//! Uses Windows OS native `Windows::Web::Http::HttpClient` (Schannel TLS 1.3 + system proxy)
//! with zero OpenSSL dependencies, plus RFC 7636 S256 PKCE challenge generation.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_BAOLEI_HUB: &str = "https://baolei.zygskins.cn";
pub const OIDC_CLIENT_ID: &str = "airsend-diy";

pub fn unix_ms_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn pkce_s256_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

pub fn random_token_url_safe(num_bytes: u32) -> String {
    #[cfg(windows)]
    {
        use windows::Security::Cryptography::CryptographicBuffer;
        use windows::Storage::Streams::DataReader;
        if let Ok(buf) = CryptographicBuffer::GenerateRandom(num_bytes) {
            if let Ok(reader) = DataReader::FromBuffer(&buf) {
                let mut bytes = vec![0u8; num_bytes as usize];
                if reader.ReadBytes(&mut bytes).is_ok() {
                    return URL_SAFE_NO_PAD.encode(&bytes);
                }
            }
        }
    }
    let seed = format!("{}-{:?}", unix_ms_now(), std::thread::current().id());
    let digest = Sha256::digest(seed.as_bytes());
    URL_SAFE_NO_PAD.encode(&digest[..(num_bytes as usize).min(32)])
}

pub fn generate_pkce_pair() -> (String, String) {
    let verifier = random_token_url_safe(32);
    let challenge = pkce_s256_challenge(&verifier);
    (verifier, challenge)
}

pub fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn url_decode(s: &str) -> String {
    let mut bytes = Vec::with_capacity(s.len());
    let raw = s.as_bytes();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'+' {
            bytes.push(b' ');
            i += 1;
        } else if raw[i] == b'%' && i + 2 < raw.len() {
            if let Ok(hex_str) = std::str::from_utf8(&raw[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    bytes.push(val);
                    i += 3;
                    continue;
                }
            }
            bytes.push(raw[i]);
            i += 1;
        } else {
            bytes.push(raw[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

pub fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let trimmed = query.trim_start_matches('?');
    for part in trimmed.split('&') {
        if part.is_empty() {
            continue;
        }
        let (k, v) = part.split_once('=').unwrap_or((part, ""));
        map.insert(url_decode(k), url_decode(v));
    }
    map
}

pub fn open_system_browser(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开浏览器失败: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("browser launch is only supported on Windows".into())
    }
}

#[cfg(windows)]
mod win_http {
    use super::*;
    use windows::Foundation::Uri;
    use windows::Storage::Streams::UnicodeEncoding;
    use windows::Web::Http::{HttpClient, HttpStringContent};
    use windows_core::HSTRING;

    fn make_client(bearer: Option<&str>) -> Result<HttpClient, String> {
        let client = HttpClient::new().map_err(|e| e.to_string())?;
        let headers = client.DefaultRequestHeaders().map_err(|e| e.to_string())?;
        let _ = headers.TryAppendWithoutValidation(
            &HSTRING::from("User-Agent"),
            &HSTRING::from("AirSend-DIY/0.5"),
        );
        let _ = headers.TryAppendWithoutValidation(
            &HSTRING::from("Accept"),
            &HSTRING::from("application/json"),
        );
        if let Some(tok) = bearer {
            let _ = headers.TryAppendWithoutValidation(
                &HSTRING::from("Authorization"),
                &HSTRING::from(format!("Bearer {tok}")),
            );
        }
        Ok(client)
    }

    pub fn request_raw(
        method: &str,
        url: &str,
        bearer: Option<&str>,
        body: Option<(&str, &str)>,
    ) -> Result<(u16, Value), String> {
        let client = make_client(bearer)?;
        let uri = Uri::CreateUri(&HSTRING::from(url)).map_err(|e| format!("URL 无效: {e}"))?;
        let resp = match (method, body) {
            ("POST", Some((raw, media_type))) => {
                let content = HttpStringContent::CreateFromStringWithEncodingAndMediaType(
                    &HSTRING::from(raw),
                    UnicodeEncoding::Utf8,
                    &HSTRING::from(media_type),
                )
                .map_err(|e| e.to_string())?;
                client.PostAsync(&uri, &content).map_err(|e| e.to_string())?.get().map_err(|e| e.to_string())?
            }
            ("PUT", Some((raw, media_type))) => {
                let content = HttpStringContent::CreateFromStringWithEncodingAndMediaType(
                    &HSTRING::from(raw),
                    UnicodeEncoding::Utf8,
                    &HSTRING::from(media_type),
                )
                .map_err(|e| e.to_string())?;
                client.PutAsync(&uri, &content).map_err(|e| e.to_string())?.get().map_err(|e| e.to_string())?
            }
            _ => client.GetAsync(&uri).map_err(|e| e.to_string())?.get().map_err(|e| e.to_string())?,
        };
        let code = resp.StatusCode().map_err(|e| e.to_string())?.0 as u16;
        let text = resp
            .Content()
            .and_then(|c| c.ReadAsStringAsync())
            .and_then(|op| op.get())
            .map(|h| h.to_string_lossy())
            .unwrap_or_default();
        let _ = resp.Close();
        let _ = client.Close();
        let parsed = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| serde_json::json!({ "raw": text }));
        Ok((code, parsed))
    }
}

pub fn http_get_json(url: &str, bearer: Option<&str>) -> Result<(u16, Value), String> {
    #[cfg(windows)]
    {
        win_http::request_raw("GET", url, bearer, None)
    }
    #[cfg(not(windows))]
    {
        let _ = (url, bearer);
        Err("Windows HTTP client unavailable".into())
    }
}

pub fn http_put_json(url: &str, bearer: &str, body: &Value) -> Result<(u16, Value), String> {
    #[cfg(windows)]
    {
        let s = serde_json::to_string(body).map_err(|e| e.to_string())?;
        win_http::request_raw("PUT", url, Some(bearer), Some((&s, "application/json")))
    }
    #[cfg(not(windows))]
    {
        let _ = (url, bearer, body);
        Err("Windows HTTP client unavailable".into())
    }
}

pub fn http_post_form(url: &str, pairs: &[(&str, &str)]) -> Result<(u16, Value), String> {
    #[cfg(windows)]
    {
        let encoded: String = pairs
            .iter()
            .map(|(k, v)| format!("{}={}", url_encode(k), url_encode(v)))
            .collect::<Vec<_>>()
            .join("&");
        win_http::request_raw(
            "POST",
            url,
            None,
            Some((&encoded, "application/x-www-form-urlencoded")),
        )
    }
    #[cfg(not(windows))]
    {
        let _ = (url, pairs);
        Err("Windows HTTP client unavailable".into())
    }
}

pub fn summarize_http_error(code: u16, body: &Value) -> String {
    for key in ["error_description", "message", "error"] {
        if let Some(msg) = body.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            return msg.chars().take(160).collect();
        }
    }
    if let Some(raw) = body.get("raw").and_then(Value::as_str) {
        let lower = raw.to_ascii_lowercase();
        if raw.contains("SamWAF") || raw.contains("您的访问被阻止") || raw.contains("请求被阻止") {
            return "请求被边缘网关 WAF 安全策略拦截，请联系管理员放行对应接口".into();
        }
        if lower.contains("<!doctype") || lower.contains("<html") || lower.contains("<style") {
            return format!("边缘网关返回异常页面 (HTTP {code})");
        }
        let compact = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        if !compact.is_empty() {
            return compact.chars().take(140).collect();
        }
    }
    format!("HTTP 状态码 {code}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc7636_pkce_s256_vector_query_parser_and_waf_sanitizer_work() {
        assert_eq!(
            pkce_s256_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let q = parse_query_params("?code=abc%2B123&state=st_99");
        assert_eq!(q.get("code").map(String::as_str), Some("abc+123"));
        assert_eq!(q.get("state").map(String::as_str), Some("st_99"));
        let waf = serde_json::json!({ "raw": "<!DOCTYPE html><html><style>body{}</style><h1>您的访问被阻止</h1>安全防护由SamWAF提供</html>" });
        assert!(summarize_http_error(403, &waf).contains("WAF"));
        assert!(!summarize_http_error(403, &waf).contains("<!DOCTYPE"));
    }
}
