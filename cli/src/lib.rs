//! The `mini` command: login (sync token in the macOS Keychain), preview (the site's own server on localhost),
//! sync (only new or changed files, logs merged both ways). See cli/README.md.
pub mod config;
pub mod contacts;
pub mod invites;
pub mod keychain;
pub mod local;
pub mod mail;
pub mod mail_preview;
pub mod preview;
pub mod remote;
pub mod summary;
pub mod sync;
