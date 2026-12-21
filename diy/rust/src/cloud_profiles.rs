//! Bastion (`baolei`) OIDC Account Login + Cloud (`/api/app-data/airsend-diy`) & Local Config Archives (`cloud_profiles.rs`).

use crate::baolei_http::{
    generate_pkce_pair, http_get_json, http_post_form, http_put_json, open_system_browser,
    parse_query_params, random_token_url_safe, summarize_http_error, unix_ms_now, url_encode,
    DEFAULT_BAOLEI_HUB, OIDC_CLIENT_ID,
};
use crate::hooks;
use crate::multi_capture;
use crate::settings::{self, DiyRoutingConfig};
use crate::soundbar_takeover::{self, TakeoverStore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

const AUTH_FILE: &str = "diy-baolei-auth.json";
const LOCAL_PROFILES_FILE: &str = "diy-local-profiles.json";

#[derive(Clone)]
struct PendingOidcLogin {
    hub_url: String,
    redirect_uri: String,
    state: String,
    code_verifier: String,
}

static PENDING_LOGIN: OnceLock<Mutex<Option<PendingOidcLogin>>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AirSendConfigBundle {
    pub routing: DiyRoutingConfig,
    pub airplay_latency_ms: u32,
    pub takeover: TakeoverStore,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedConfigProfile {
    pub id: String,
    pub name: String,
    pub note: String,
    pub machine_name: String,
    pub updated_unix_ms: u64,
    pub synced_to_cloud: bool,
    pub bundle: AirSendConfigBundle,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
struct LocalProfileStore {
    pub cloud_version: Option<u64>,
    pub last_cloud_sync_ms: Option<u64>,
    pub profiles: Vec<SavedConfigProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
struct CloudVaultPayload {
    pub schema: u32,
    pub updated_by_machine: String,
    pub updated_unix_ms: u64,
    pub profiles: Vec<SavedConfigProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaoleiUserView {
    pub sub: String,
    pub username: String,
    pub display_name: String,
    pub groups: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAuthSession {
    pub hub_url: String,
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at_ms: u64,
    pub user: BaoleiUserView,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfilesOverview {
    pub logged_in: bool,
    pub hub_url: String,
    pub user: Option<BaoleiUserView>,
    pub cloud_version: Option<u64>,
    pub last_cloud_sync_ms: Option<u64>,
    pub machine_name: String,
    pub profiles: Vec<SavedConfigProfile>,
}

fn machine_name() -> String {
    std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_else(|_| "Windows-PC".into())
}

fn load_local_store(dir: &Path) -> LocalProfileStore {
    fs::read_to_string(dir.join(LOCAL_PROFILES_FILE)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_local_store(dir: &Path, st: &LocalProfileStore) -> Result<(), String> {
    let _ = fs::create_dir_all(dir);
    fs::write(dir.join(LOCAL_PROFILES_FILE), serde_json::to_string_pretty(st).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn load_auth(dir: &Path) -> Option<StoredAuthSession> {
    fs::read_to_string(dir.join(AUTH_FILE)).ok().and_then(|s| serde_json::from_str(&s).ok())
}

fn save_auth(dir: &Path, auth: &StoredAuthSession) -> Result<(), String> {
    let _ = fs::create_dir_all(dir);
    fs::write(dir.join(AUTH_FILE), serde_json::to_string_pretty(auth).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn capture_current_bundle(dir: &Path) -> AirSendConfigBundle {
    AirSendConfigBundle {
        routing: settings::load_config(dir),
        airplay_latency_ms: hooks::current_active_airplay_latency_ms(),
        takeover: soundbar_takeover::load_store(dir),
    }
}

pub fn apply_bundle_live(dir: &Path, bundle: &AirSendConfigBundle) -> Result<(), String> {
    let saved_routing = settings::save_config(dir, bundle.routing.clone())?;
    multi_capture::notify_routing_changed(saved_routing.clone());
    let _ = hooks::recommended_render_delay_ms(Some(bundle.airplay_latency_ms));
    let _ = soundbar_takeover::update_policy(
        dir,
        &json!({
            "auto_takeover_bypass": bundle.takeover.auto_takeover_bypass,
            "flatten_hw_channels_on_pc": bundle.takeover.flatten_hw_channels_on_pc,
            "return_to_tv_on_stop": bundle.takeover.return_to_tv_on_stop,
            "preferred_tv_input": bundle.takeover.preferred_tv_input,
            "tv_volume": bundle.takeover.tv_snapshot.wifi_volume,
        }),
    );
    let ev = json!({ "config": saved_routing, "restored_profile": true });
    crate::ai_api::emit_ui_event("diy://routing-changed", &ev);
    crate::ai_api::emit_ui_event("diy://takeover-updated", &ev);
    Ok(())
}

pub fn get_overview(dir: &Path) -> ProfilesOverview {
    let store = load_local_store(dir);
    let auth = load_auth(dir);
    ProfilesOverview {
        logged_in: auth.is_some(),
        hub_url: auth.as_ref().map(|a| a.hub_url.clone()).unwrap_or_else(|| DEFAULT_BAOLEI_HUB.into()),
        user: auth.map(|a| a.user),
        cloud_version: store.cloud_version,
        last_cloud_sync_ms: store.last_cloud_sync_ms,
        machine_name: machine_name(),
        profiles: store.profiles,
    }
}

pub fn save_local_profile(dir: &Path, name: &str, note: &str, overwrite_id: Option<&str>) -> Result<ProfilesOverview, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("配置存档名称不能为空".into());
    }
    let mut store = load_local_store(dir);
    let now = unix_ms_now();
    let id = overwrite_id
        .filter(|s| !s.trim().is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| store.profiles.iter().find(|p| p.name == trimmed).map(|p| p.id.clone()))
        .unwrap_or_else(|| format!("prof-{now}"));
    let entry = SavedConfigProfile {
        id: id.clone(),
        name: trimmed.to_string(),
        note: note.trim().to_string(),
        machine_name: machine_name(),
        updated_unix_ms: now,
        synced_to_cloud: false,
        bundle: capture_current_bundle(dir),
    };
    if let Some(slot) = store.profiles.iter_mut().find(|p| p.id == id) {
        *slot = entry;
    } else {
        store.profiles.insert(0, entry);
    }
    save_local_store(dir, &store)?;
    Ok(get_overview(dir))
}

pub fn apply_profile_by_id(dir: &Path, id: &str) -> Result<ProfilesOverview, String> {
    let store = load_local_store(dir);
    let found = store.profiles.iter().find(|p| p.id == id).ok_or_else(|| format!("未找到配置存档: {id}"))?;
    apply_bundle_live(dir, &found.bundle)?;
    Ok(get_overview(dir))
}

pub fn delete_profile_by_id(dir: &Path, id: &str, also_cloud: bool) -> Result<ProfilesOverview, String> {
    let mut store = load_local_store(dir);
    store.profiles.retain(|p| p.id != id);
    save_local_store(dir, &store)?;
    if also_cloud && load_auth(dir).is_some() {
        let _ = push_store_to_cloud(dir, &mut store);
    }
    Ok(get_overview(dir))
}

pub fn export_profile_json(dir: &Path, id: Option<&str>) -> Result<String, String> {
    let store = load_local_store(dir);
    let prof = if let Some(target_id) = id.filter(|s| !s.is_empty()) {
        store.profiles.into_iter().find(|p| p.id == target_id).ok_or_else(|| "未找到指定存档".to_string())?
    } else {
        SavedConfigProfile {
            id: format!("prof-{}", unix_ms_now()),
            name: format!("{} 导出的声学配置", machine_name()),
            note: "本地 JSON 导出备份".into(),
            machine_name: machine_name(),
            updated_unix_ms: unix_ms_now(),
            synced_to_cloud: false,
            bundle: capture_current_bundle(dir),
        }
    };
    serde_json::to_string_pretty(&prof).map_err(|e| e.to_string())
}

pub fn import_profile_json(dir: &Path, raw_json: &str, apply_now: bool) -> Result<ProfilesOverview, String> {
    let mut prof: SavedConfigProfile = serde_json::from_str(raw_json).map_err(|e| format!("配置 JSON 格式不正确: {e}"))?;
    prof.updated_unix_ms = unix_ms_now();
    prof.synced_to_cloud = false;
    if prof.id.trim().is_empty() {
        prof.id = format!("prof-{}", prof.updated_unix_ms);
    }
    if apply_now {
        apply_bundle_live(dir, &prof.bundle)?;
    }
    let mut store = load_local_store(dir);
    if let Some(slot) = store.profiles.iter_mut().find(|p| p.id == prof.id) {
        *slot = prof;
    } else {
        store.profiles.insert(0, prof);
    }
    save_local_store(dir, &store)?;
    Ok(get_overview(dir))
}

pub fn start_baolei_login(hub_override: Option<&str>, callback_port: u16) -> Result<Value, String> {
    let hub = hub_override.map(str::trim).filter(|s| !s.is_empty()).unwrap_or(DEFAULT_BAOLEI_HUB).trim_end_matches('/').to_string();
    let redirect_uri = format!("http://127.0.0.1:{callback_port}/oidc/callback");
    let (verifier, challenge) = generate_pkce_pair();
    let state = random_token_url_safe(18);
    if let Ok(mut guard) = PENDING_LOGIN.get_or_init(|| Mutex::new(None)).lock() {
        *guard = Some(PendingOidcLogin {
            hub_url: hub.clone(),
            redirect_uri: redirect_uri.clone(),
            state: state.clone(),
            code_verifier: verifier,
        });
    }
    let authorize_url = format!(
        "{hub}/oidc/authorize?response_type=code&client_id={}&redirect_uri={}&scope={}&state={}&code_challenge={}&code_challenge_method=S256",
        url_encode(OIDC_CLIENT_ID),
        url_encode(&redirect_uri),
        url_encode("openid profile email groups"),
        url_encode(&state),
        url_encode(&challenge),
    );
    open_system_browser(&authorize_url)?;
    Ok(json!({ "authorize_url": authorize_url, "redirect_uri": redirect_uri, "hub_url": hub }))
}

pub fn handle_oidc_callback(dir: &Path, query_str: &str) -> Result<String, String> {
    let params = parse_query_params(query_str);
    if let Some(err) = params.get("error") {
        let desc = params.get("error_description").cloned().unwrap_or_default();
        return Err(format!("堡垒机授权拒绝 ({err}): {desc}"));
    }
    let code = params.get("code").ok_or_else(|| "缺少授权码 code".to_string())?;
    let state = params.get("state").ok_or_else(|| "缺少防伪参数 state".to_string())?;
    let pending = PENDING_LOGIN.get().and_then(|m| m.lock().ok().and_then(|mut g| g.take())).ok_or_else(|| "未找到待处理登录请求，请回到软件重按登录".to_string())?;
    if &pending.state != state {
        return Err("登录 state 校验不匹配，已拦截".into());
    }

    let (status, tok_json) = http_post_form(
        &format!("{}/oidc/token", pending.hub_url),
        &[
            ("grant_type", "authorization_code"),
            ("client_id", OIDC_CLIENT_ID),
            ("code", code),
            ("redirect_uri", &pending.redirect_uri),
            ("code_verifier", &pending.code_verifier),
        ],
    )?;
    if status != 200 {
        return Err(format!("堡垒机换取令牌失败 ({status}): {}", summarize_http_error(status, &tok_json)));
    }
    let access_token = tok_json.get("access_token").and_then(Value::as_str).ok_or_else(|| "返回缺少 access_token".to_string())?.to_string();
    let refresh_token = tok_json.get("refresh_token").and_then(Value::as_str).unwrap_or("").to_string();
    let expires_in = tok_json.get("expires_in").and_then(Value::as_u64).unwrap_or(900);

    let (_, uinfo) = http_get_json(&format!("{}/oidc/userinfo", pending.hub_url), Some(&access_token))?;
    let username = uinfo.get("preferred_username").and_then(Value::as_str).unwrap_or("staff").to_string();
    let display_name = uinfo.get("name").and_then(Value::as_str).unwrap_or(&username).to_string();
    let groups = uinfo.get("groups").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(ToOwned::to_owned).collect()).unwrap_or_default();

    let session = StoredAuthSession {
        hub_url: pending.hub_url,
        access_token,
        refresh_token,
        expires_at_ms: unix_ms_now() + expires_in * 1000,
        user: BaoleiUserView {
            sub: uinfo.get("sub").and_then(Value::as_str).unwrap_or("").into(),
            username,
            display_name: display_name.clone(),
            groups,
        },
    };
    save_auth(dir, &session)?;
    let _ = cloud_sync_bidirectional(dir);
    if let Ok(val) = serde_json::to_value(get_overview(dir)) {
        crate::ai_api::emit_ui_event("diy://cloud-updated", &val);
    }
    Ok(display_name)
}

fn ensure_valid_auth(dir: &Path) -> Result<StoredAuthSession, String> {
    let mut auth = load_auth(dir).ok_or_else(|| "尚未登录堡垒机账号".to_string())?;
    if unix_ms_now() + 60_000 < auth.expires_at_ms {
        return Ok(auth);
    }
    if auth.refresh_token.is_empty() {
        return Err("堡垒机登录会话已过期，请重新点击登录".into());
    }
    let (status, tok_json) = http_post_form(
        &format!("{}/oidc/token", auth.hub_url),
        &[("grant_type", "refresh_token"), ("client_id", OIDC_CLIENT_ID), ("refresh_token", &auth.refresh_token)],
    )?;
    if status != 200 {
        let _ = fs::remove_file(dir.join(AUTH_FILE));
        return Err("堡垒机会话已过期或已注销，请重新登录".into());
    }
    if let Some(at) = tok_json.get("access_token").and_then(Value::as_str) {
        auth.access_token = at.to_string();
    }
    if let Some(rt) = tok_json.get("refresh_token").and_then(Value::as_str) {
        auth.refresh_token = rt.to_string();
    }
    auth.expires_at_ms = unix_ms_now() + tok_json.get("expires_in").and_then(Value::as_u64).unwrap_or(900) * 1000;
    save_auth(dir, &auth)?;
    Ok(auth)
}

fn push_store_to_cloud(dir: &Path, store: &mut LocalProfileStore) -> Result<(), String> {
    let auth = ensure_valid_auth(dir)?;
    let url = format!("{}/api/app-data/{OIDC_CLIENT_ID}", auth.hub_url);
    for p in &mut store.profiles {
        p.synced_to_cloud = true;
    }
    let payload = CloudVaultPayload {
        schema: 1,
        updated_by_machine: machine_name(),
        updated_unix_ms: unix_ms_now(),
        profiles: store.profiles.clone(),
    };
    let data_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let body = match store.cloud_version {
        Some(ver) => json!({ "data": data_str, "baseVersion": ver }),
        None => json!({ "data": data_str }),
    };
    let (mut code, mut res) = http_put_json(&url, &auth.access_token, &body)?;
    if code == 409 {
        (code, res) = http_put_json(&url, &auth.access_token, &json!({ "data": data_str }))?;
    }
    if code != 200 {
        return Err(format!("上传云端存档失败 ({code}): {}", summarize_http_error(code, &res)));
    }
    store.cloud_version = res.get("version").and_then(Value::as_u64);
    store.last_cloud_sync_ms = Some(unix_ms_now());
    save_local_store(dir, store)
}

pub fn cloud_sync_bidirectional(dir: &Path) -> Result<ProfilesOverview, String> {
    let auth = ensure_valid_auth(dir)?;
    let url = format!("{}/api/app-data/{OIDC_CLIENT_ID}", auth.hub_url);
    let (code, res) = http_get_json(&url, Some(&auth.access_token))?;
    let mut local = load_local_store(dir);
    if code == 200 {
        if let Some(raw_data) = res.get("data").and_then(Value::as_str) {
            if let Ok(cloud_vault) = serde_json::from_str::<CloudVaultPayload>(raw_data) {
                for mut cp in cloud_vault.profiles {
                    cp.synced_to_cloud = true;
                    match local.profiles.iter_mut().find(|lp| lp.id == cp.id) {
                        Some(lp) if cp.updated_unix_ms > lp.updated_unix_ms => *lp = cp,
                        None => local.profiles.push(cp),
                        _ => {}
                    }
                }
            }
        }
        local.cloud_version = res.get("version").and_then(Value::as_u64);
    } else if code != 404 {
        return Err(format!("拉取堡垒机云端配置失败 ({code}): {}", summarize_http_error(code, &res)));
    }
    local.profiles.sort_by(|a, b| b.updated_unix_ms.cmp(&a.updated_unix_ms));
    push_store_to_cloud(dir, &mut local)?;
    Ok(get_overview(dir))
}

pub fn cloud_push_current(dir: &Path, name: &str, note: &str, overwrite_id: Option<&str>) -> Result<ProfilesOverview, String> {
    let _ = save_local_profile(dir, name, note, overwrite_id)?;
    cloud_sync_bidirectional(dir)
}

pub fn logout_baolei(dir: &Path) -> Result<ProfilesOverview, String> {
    if let Some(auth) = load_auth(dir) {
        if !auth.refresh_token.is_empty() {
            let _ = http_post_form(&format!("{}/oidc/revoke", auth.hub_url), &[("client_id", OIDC_CLIENT_ID), ("token", &auth.refresh_token)]);
        }
    }
    let _ = fs::remove_file(dir.join(AUTH_FILE));
    Ok(get_overview(dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_profile_save_export_and_import_roundtrip() {
        let tmp = std::env::temp_dir().join("airsend-cloud-prof-test");
        let _ = fs::remove_dir_all(&tmp);
        let ov = save_local_profile(&tmp, "客厅 Hi-Fi 存档", "Q95K + QCC3095", None).unwrap();
        let exported = export_profile_json(&tmp, Some(&ov.profiles[0].id)).unwrap();
        let _ = delete_profile_by_id(&tmp, &ov.profiles[0].id, false).unwrap();
        assert_eq!(get_overview(&tmp).profiles.len(), 0);
        assert_eq!(import_profile_json(&tmp, &exported, false).unwrap().profiles[0].name, "客厅 Hi-Fi 存档");
        let _ = fs::remove_dir_all(&tmp);
    }
}
