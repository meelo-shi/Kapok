//! Desktop binary entrypoint for Kapok (Windows & Linux).
//!
//! Delegates startup to `kapok_lib::run` while suppressing the extra Windows console window in
//! release builds.

// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    kapok_lib::run()
}
