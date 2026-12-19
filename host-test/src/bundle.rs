// Bundle loading: manifest.toml + app.wasm. Signatures/web output are M3+.

use anyhow::{bail, Context, Result};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
pub struct Manifest {
    pub id: String,
    #[allow(dead_code)]
    pub name: Name,
    pub version: String,
    pub tier: String,
    pub capabilities: Capabilities,
}

#[derive(Debug, Deserialize)]
pub struct Name {
    #[allow(dead_code)]
    pub en: String,
    #[allow(dead_code)]
    pub vi: String,
}

#[derive(Debug, Deserialize)]
pub struct Capabilities {
    /// "own" | false
    #[serde(default)]
    pub storage: StorageCap,
    #[serde(default)]
    pub notify: bool,
    #[serde(default)]
    pub canvas: bool,
    /// Entity-layer access by type (E2). Present = `data` interface granted.
    #[serde(default)]
    pub data: Option<DataCap>,
    /// Small per-app private UI-state store (E2).
    #[serde(default)]
    pub scratch: bool,
    /// Host-mediated LLM access (ai capability). Present = granted.
    #[serde(default)]
    pub ai: Option<AiCap>,
    /// Host-mediated HTTP GET (net capability). Present = granted.
    #[serde(default)]
    pub net: Option<NetCap>,
    /// Host-mediated blob storage on R2 (files capability). Present = granted.
    #[serde(default)]
    pub files: Option<FilesCap>,
    // The five capabilities below are declared as a table whose fields the orchestrator reads (bucket name,
    // connector id, …). The test host only needs to know WHETHER each is declared, to link its interface.
    /// The owner's external bucket (bucket capability). Present = granted.
    #[serde(default)]
    pub bucket: Option<toml::Value>,
    /// App-controlled media playback (player capability). Present = granted.
    #[serde(default)]
    pub player: Option<toml::Value>,
    /// An owner-registered external service (connector capability). Present = granted.
    #[serde(default)]
    pub connector: Option<toml::Value>,
    /// The owner-approved context pack (context capability). Present = granted.
    #[serde(default)]
    pub context: Option<toml::Value>,
    /// The device's position (location capability). Present = granted.
    #[serde(default)]
    pub location: Option<toml::Value>,
}

/// A capability declared as a table (or `true`) is granted; absent or `false` is not.
fn declared(v: &Option<toml::Value>) -> bool {
    !matches!(v, None | Some(toml::Value::Boolean(false)))
}

#[derive(Debug, Deserialize, Default)]
pub struct FilesCap {
    #[serde(default)]
    #[allow(dead_code)]
    pub daily_cap: u32,
    #[serde(default)]
    #[allow(dead_code)]
    pub shared: Option<FilesShared>,
}

#[derive(Debug, Deserialize, Default)]
pub struct FilesShared {
    #[serde(default)]
    #[allow(dead_code)]
    pub read: Vec<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub write: Vec<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct NetCap {
    #[serde(default)]
    #[allow(dead_code)]
    pub hosts: Vec<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub daily_cap: u32,
}

#[derive(Debug, Deserialize, Default)]
pub struct AiCap {
    #[serde(default)]
    #[allow(dead_code)]
    pub tier: String,
    #[serde(default)]
    #[allow(dead_code)]
    pub daily_cap: u32,
}

#[derive(Debug, Deserialize, Default)]
pub struct DataCap {
    #[serde(default)]
    #[allow(dead_code)]
    pub read: Vec<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub write: Vec<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub subscribe: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum StorageCap {
    Mode(String),
    Off(bool),
}

impl Default for StorageCap {
    fn default() -> Self {
        StorageCap::Off(false)
    }
}

impl Capabilities {
    pub fn storage_granted(&self) -> bool {
        matches!(&self.storage, StorageCap::Mode(m) if m == "own")
    }
    pub fn data_granted(&self) -> bool {
        self.data.is_some()
    }
    pub fn scratch_granted(&self) -> bool {
        self.scratch
    }
    pub fn ai_granted(&self) -> bool {
        self.ai.is_some()
    }
    pub fn net_granted(&self) -> bool {
        self.net.is_some()
    }
    pub fn files_granted(&self) -> bool {
        self.files.is_some()
    }
    pub fn bucket_granted(&self) -> bool {
        declared(&self.bucket)
    }
    pub fn player_granted(&self) -> bool {
        declared(&self.player)
    }
    pub fn connector_granted(&self) -> bool {
        declared(&self.connector)
    }
    pub fn context_granted(&self) -> bool {
        declared(&self.context)
    }
    pub fn location_granted(&self) -> bool {
        declared(&self.location)
    }
}

pub struct Bundle {
    pub manifest: Manifest,
    pub wasm: Vec<u8>,
}

pub fn load(dir: &Path) -> Result<Bundle> {
    let mpath = dir.join("manifest.toml");
    let mtext = std::fs::read_to_string(&mpath)
        .with_context(|| format!("reading {}", mpath.display()))?;
    let manifest: Manifest =
        toml::from_str(&mtext).with_context(|| format!("parsing {}", mpath.display()))?;

    if manifest.tier != "cards" && manifest.tier != "view" {
        bail!("unsupported tier {:?}; supported: \"cards\", \"view\"", manifest.tier);
    }

    let wpath = dir.join("app.wasm");
    let wasm = std::fs::read(&wpath).with_context(|| format!("reading {}", wpath.display()))?;

    Ok(Bundle { manifest, wasm })
}
