#!/usr/bin/env node
/**
 * AirSend-DIY Local AI Acoustic Monitoring & Direct Tuning CLI (`diy/ai-ctl.mjs`).
 *
 * Talks directly to the running AirSend-DIY desktop engine over `http://127.0.0.1:18960`.
 * Any AI agent (Claude Code / Codex / Cursor / Antigravity) or user can monitor live 10-band
 * spectrum dBFS + limiter headroom and push 0.1dB fine-tuning changes in real time!
 *
 * Usage examples:
 *   node diy/ai-ctl.mjs help
 *   node diy/ai-ctl.mjs monitor
 *   node diy/ai-ctl.mjs preset hifi_music
 *   node diy/ai-ctl.mjs eq 31=+2.0 62=+3.5 125=-2.5 2k=+1.8 16k=+2.5 clarity=35 warmth=20 drc=15 subsonic=on width=125
 *   node diy/ai-ctl.mjs channel sub=125 center=115 surround=135 xover=110
 *   node diy/ai-ctl.mjs test subwoofer
 *   node diy/ai-ctl.mjs volume sb=20 pc=40
 *   node diy/ai-ctl.mjs sync 590
 *   node diy/ai-ctl.mjs calibrate
 *   node diy/ai-ctl.mjs quality lossless|high|balanced_wifi|weak_wifi
 */

const PORT = process.env.AIRSEND_AI_PORT || "18960";
const BASE = `http://127.0.0.1:${PORT}`;

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}

function parseBool(v) {
  return ["1", "true", "on", "yes"].includes(String(v).toLowerCase());
}

function renderBar(dbfs) {
  const norm = Math.max(0, Math.min(20, Math.round(((dbfs + 72) / 72) * 20)));
  return "█".repeat(norm) + "░".repeat(20 - norm);
}

async function main() {
  const [cmd = "monitor", ...args] = process.argv.slice(2);

  if (cmd === "help" || cmd === "--help") {
    console.log(JSON.stringify(await req("GET", "/api/help"), null, 2));
    return;
  }

  if (cmd === "monitor" || cmd === "status") {
    const m = await req("GET", "/api/monitor");
    if (args.includes("--json")) {
      console.log(JSON.stringify(m, null, 2));
      return;
    }
    const t = m.telemetry;
    console.log(`=== AirSend-DIY AI 实时声学监控 (${BASE}) ===`);
    console.log(
      `推流状态: ${m.streaming_active ? "活跃推流中" : "待机"} | 出声模式: ${m.local_output} | 同步延迟: ${m.sync_delay_ms}ms | 缓冲: ${m.airplay_latency_ms}ms | 音质: ${m.stream_quality}`,
    );
    console.log(
      `实时响度: RMS ${Number(t.rms_dbfs).toFixed(1)} dBFS | 峰值 ${Number(t.peak_dbfs).toFixed(1)} dBFS | 限幅压缩 -${Number(t.limiter_reduction_db).toFixed(1)} dB | 低频/人声比 ${t.bass_to_vocal_ratio_db >= 0 ? "+" : ""}${Number(t.bass_to_vocal_ratio_db).toFixed(1)} dB`,
    );
    console.log("--- 实时 10 段频谱能量 & 当前 EQ 增益 ---");
    t.spectrum_labels.forEach((lbl, i) => {
      const db = t.spectrum_10_dbfs[i];
      const gain = m.software_eq.bands_10_db[i];
      const gStr = `${gain >= 0 ? "+" : ""}${gain.toFixed(1)}dB`.padStart(7);
      console.log(`  ${lbl.padEnd(5)} [${renderBar(db)}] ${String(db.toFixed(1)).padStart(6)} dBFS  (EQ: ${gStr})`);
    });
    console.log(
      `塑形参数: 预设=${m.software_eq.preset} | 低音炮=${m.software_eq.bass_db}dB | 高音=${m.software_eq.treble_db}dB | 对白清晰度=${m.software_eq.dialog_clarity}% | 温暖谐波=${m.software_eq.warmth}% | 夜间稳音DRC=${m.software_eq.night_drc}% | 28Hz防驻波=${m.software_eq.subsonic_filter} | 声场=${m.software_eq.stereo_width}%`,
    );
    console.log("AI 实时声学诊断:", t.ai_diagnosis.join("；"));
    return;
  }

  if (cmd === "preset") {
    const out = await req("POST", "/api/tuning", { preset: args[0] || "hifi_music" });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "eq") {
    const patch = { band_hz: {} };
    for (const tok of args) {
      const [k, rawV] = tok.split("=");
      if (!k || rawV === undefined) continue;
      const key = k.toLowerCase();
      if (["preamp", "preamp_db"].includes(key)) patch.preamp_db = Number(rawV);
      else if (["bass", "bass_db"].includes(key)) patch.bass_db = Number(rawV);
      else if (["treble", "treble_db"].includes(key)) patch.treble_db = Number(rawV);
      else if (["width", "stereo_width"].includes(key)) patch.stereo_width = Number(rawV);
      else if (["balance"].includes(key)) patch.balance = Number(rawV);
      else if (["clarity", "dialog_clarity"].includes(key)) patch.dialog_clarity = Number(rawV);
      else if (["warmth"].includes(key)) patch.warmth = Number(rawV);
      else if (["drc", "night_drc"].includes(key)) patch.night_drc = Number(rawV);
      else if (["subsonic", "subsonic_filter"].includes(key)) patch.subsonic_filter = parseBool(rawV);
      else if (["loudness"].includes(key)) patch.loudness = parseBool(rawV);
      else if (["enabled"].includes(key)) patch.enabled = parseBool(rawV);
      else patch.band_hz[key] = Number(rawV);
    }
    console.log(JSON.stringify(await req("POST", "/api/tuning", patch), null, 2));
    return;
  }

  if (cmd === "channel" || cmd === "channels") {
    const patch = {};
    for (const tok of args) {
      const [k, v] = tok.split("=");
      if (!k || v === undefined) continue;
      if (k === "fl" || k === "front_left") patch.front_left_pct = Number(v);
      else if (k === "center" || k === "c") patch.center_pct = Number(v);
      else if (k === "fr" || k === "front_right") patch.front_right_pct = Number(v);
      else if (k === "sub" || k === "subwoofer") patch.subwoofer_pct = Number(v);
      else if (k === "surround" || k === "sur") patch.surround_pct = Number(v);
      else if (k === "xover" || k === "crossover_hz") patch.crossover_hz = Number(v);
      else if (k === "deharsh" || k === "surround_deharsh") patch.surround_deharsh = Number(v);
      else if (k === "sub_mute") patch.subwoofer_muted = parseBool(v);
      else if (k === "sur_mute") patch.surround_muted = parseBool(v);
    }
    console.log(JSON.stringify(await req("POST", "/api/channels", patch), null, 2));
    return;
  }

  if (cmd === "test") {
    const out = await req("POST", "/api/action", {
      action: "test_speaker_unit",
      payload: { unit: args[0] || "subwoofer" },
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "volume") {
    for (const tok of args) {
      const [k, v] = tok.split("=");
      if (k === "sb" || k === "soundbar") {
        console.log(
          JSON.stringify(
            await req("POST", "/api/action", {
              action: "soundbar_cmd",
              payload: { cmd: "set_volume", volume: Number(v) },
            }),
          ),
        );
      } else if (k === "pc") {
        console.log(
          JSON.stringify(
            await req("POST", "/api/action", {
              action: "pc_audio_set",
              payload: { volume_pct: Number(v) },
            }),
          ),
        );
      }
    }
    return;
  }

  if (cmd === "sync") {
    console.log(
      JSON.stringify(
        await req("POST", "/api/action", {
          action: "set_sync_delay",
          payload: { sync_delay_ms: Number(args[0] || 225) },
        }),
      ),
    );
    return;
  }

  if (cmd === "calibrate") {
    console.log(JSON.stringify(await req("POST", "/api/action", { action: "auto_calibrate_sync", payload: {} }), null, 2));
    return;
  }

  if (cmd === "quality") {
    console.log(
      JSON.stringify(
        await req("POST", "/api/action", {
          action: "set_stream_quality",
          payload: { quality: args[0] || "lossless" },
        }),
      ),
    );
    return;
  }

  if (cmd === "hw" || cmd === "hardware" || cmd === "scene") {
    if (args.length === 0 || args[0] === "status") {
      console.log(JSON.stringify(await req("GET", "/api/hardware"), null, 2));
      return;
    }
    if (args[0] === "pc" || args[0] === "pc_takeover") {
      console.log(JSON.stringify(await req("POST", "/api/hardware", { scene: "pc_takeover" }), null, 2));
      return;
    }
    if (args[0] === "tv" || args[0] === "tv_native") {
      console.log(
        JSON.stringify(
          await req("POST", "/api/hardware", { scene: "tv_native", switch_to_tv_input: true }),
          null,
          2,
        ),
      );
      return;
    }
    const patch = { channels: {} };
    for (const tok of args) {
      const [k, rawV] = tok.split("=");
      if (!k || rawV === undefined) continue;
      const key = k.toLowerCase();
      if (key === "input") patch.input = rawV;
      else if (key === "mode" || key === "sound_mode") patch.sound_mode = rawV;
      else if (key === "tone" || key === "bass") patch.tone_level = Number(rawV);
      else if (key === "night") patch.night_mode = parseBool(rawV);
      else if (key === "voice") patch.voice_enhance = parseBool(rawV);
      else if (key === "auto_bypass") patch.auto_takeover_bypass = parseBool(rawV);
      else if (key === "return_tv") patch.return_to_tv_on_stop = parseBool(rawV);
      else if (key === "flatten_hw") patch.flatten_hw_channels_on_pc = parseBool(rawV);
      else patch.channels[key] = Number(rawV);
    }
    if (Object.keys(patch.channels).length === 0) delete patch.channels;
    console.log(JSON.stringify(await req("POST", "/api/hardware", patch), null, 2));
    return;
  }

  console.error(`Unknown command '${cmd}'. Run: node diy/ai-ctl.mjs help`);
  process.exit(1);
}

main().catch((err) => {
  console.error(`Failed to connect to AirSend-DIY AI API at ${BASE}: ${err.message}`);
  process.exit(1);
});
