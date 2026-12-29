#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{WebviewUrl, WebviewWindowBuilder};

struct Engine(Mutex<Child>);

impl Drop for Engine {
    fn drop(&mut self) {
        if let Ok(child) = self.0.get_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn launch() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::current_exe()?.with_file_name("engine").join("contrast.exe");
    let mut command = Command::new(&path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.args(["serve", "--desktop", "--port", "0"])
        .arg("--parent").arg(std::process::id().to_string())
        .stdin(Stdio::null()).stdout(Stdio::piped()).spawn()?;
    let stdout = child.stdout.take().ok_or("Missing startup channel")?;
    let engine = Engine(Mutex::new(child));
    let mut url = String::new();
    BufReader::new(stdout).read_line(&mut url)?;
    let address: tauri::Url = url.trim().parse()?;
    if address.scheme() != "http" || address.host_str() != Some("127.0.0.1") || address.port().is_none() {
        return Err("Invalid local editor address".into());
    }
    let origin = address.origin();
    let test_window = std::env::args().skip(1).any(|arg| arg == "--test-window");
    tauri::Builder::default()
        .manage(engine)
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(address))
                .title("Contrast Studio")
                .inner_size(1400.0, 900.0)
                .min_inner_size(880.0, 620.0)
                .visible(!test_window)
                .focused(!test_window)
                .maximized(!test_window)
                .disable_drag_drop_handler()
                .on_navigation(move |url| url.origin() == origin)
                .build()?;
            if test_window {
                // A failed integration check must not leave a hidden desktop process behind.
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(90));
                    let _ = window.close();
                });
            } else {
                window.set_focus()?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

fn main() {
    if let Err(error) = launch() {
        let message = format!("Could not start Contrast Studio. {error}");
        if let Some(dir) = std::env::var_os("LOCALAPPDATA") {
            let home = std::path::PathBuf::from(dir).join("Contrast Studio");
            let _ = std::fs::create_dir_all(&home);
            let _ = std::fs::write(home.join("startup.log"), &message);
        }
        eprintln!("{message}");
        std::process::exit(1);
    }
}
