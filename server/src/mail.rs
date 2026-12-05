//! Outgoing mail: the sign-in code and the weekly teaser (teaser.rs). MINI_SMTP_URL set: sent over SMTP
//! (lettre, rustls). Unset or "log": nothing leaves the server; sign-in mails go to the server log and teaser
//! mails are written as .eml files to `$DATA_DIR/outbox/` (development). Tests use the in-memory mailer.
use crate::Settings;
use std::sync::Mutex;

#[derive(Clone, Debug, Default)]
pub struct Mail {
    pub to: String,
    pub subject: String,
    /// the plain-text part (every mail has one)
    pub body: String,
    /// the HTML part, when there is one (multipart/alternative)
    pub html: Option<String>,
    /// extra headers, e.g. List-Unsubscribe
    pub headers: Vec<(String, String)>,
}

/// The whole message (headers + parts) as lettre builds it.
pub fn message(from: &lettre::message::Mailbox, m: &Mail) -> Result<lettre::Message, String> {
    use lettre::message::header::{ContentType, HeaderName, HeaderValue};
    use lettre::message::{MultiPart, SinglePart};
    let mut b = lettre::Message::builder().from(from.clone()).to(m.to.parse().map_err(|e| format!("bad address: {e}"))?).subject(m.subject.clone());
    for (k, v) in &m.headers {
        let name = HeaderName::new_from_ascii(k.clone()).map_err(|_| format!("bad header name {k}"))?;
        b = b.raw_header(HeaderValue::new(name, v.clone()));
    }
    match &m.html {
        None => b.header(ContentType::TEXT_PLAIN).body(m.body.clone()).map_err(|e| e.to_string()),
        Some(h) => b
            .multipart(MultiPart::alternative().singlepart(SinglePart::plain(m.body.clone())).singlepart(SinglePart::html(h.clone())))
            .map_err(|e| e.to_string()),
    }
}

pub enum Mailer {
    Log,
    Smtp { transport: lettre::SmtpTransport, from: lettre::message::Mailbox },
    Memory(Mutex<Vec<Mail>>),
}

/// The sender written into .eml files in log mode when MINI_MAIL_FROM is not set.
pub const LOG_FROM: &str = "fernscout-mini <mini@localhost>";

impl Mailer {
    pub fn from_settings(s: &Settings) -> Result<Mailer, String> {
        match s.smtp_url.as_deref() {
            None | Some("log") => Ok(Mailer::Log),
            Some(url) => {
                // the mailed link must never be built from the request's Host header (link poisoning)
                if s.public_url.as_deref().map(|u| !(u.starts_with("https://") || u.starts_with("http://"))).unwrap_or(true) {
                    return Err("MINI_PUBLIC_URL (http:// or https://) is required when MINI_SMTP_URL is set".into());
                }
                // smtps://user:pass@host:465  or  smtp://user:pass@host:587?tls=required
                let transport = lettre::SmtpTransport::from_url(url).map_err(|e| format!("MINI_SMTP_URL: {e}"))?.timeout(Some(std::time::Duration::from_secs(20))).build();
                let from = s.mail_from.as_deref().ok_or("MINI_MAIL_FROM is required when MINI_SMTP_URL is set")?;
                let from = from.parse().map_err(|e| format!("MINI_MAIL_FROM: {e}"))?;
                Ok(Mailer::Smtp { transport, from })
            }
        }
    }

    pub fn is_log(&self) -> bool {
        matches!(self, Mailer::Log)
    }

    /// Blocking send (call from spawn_blocking).
    pub fn send(&self, m: Mail) -> Result<(), String> {
        match self {
            Mailer::Log => {
                eprintln!("mail (dev, not sent) to {}: {}\n{}", m.to, m.subject, m.body);
                Ok(())
            }
            Mailer::Memory(v) => {
                v.lock().unwrap().push(m);
                Ok(())
            }
            Mailer::Smtp { transport, from } => {
                use lettre::Transport;
                let msg = message(from, &m)?;
                transport.send(&msg).map(|_| ()).map_err(|e| e.to_string())
            }
        }
    }
}

/// Subject and body of the sign-in mail in the reader's language (de default, en, hu).
pub fn signin_text(lang: &str, title: &str, name: &str, code: &str, link: &str) -> (String, String) {
    match lang {
        "en" => (
            format!("Your sign-in code: {code}"),
            format!("Hi {name},\n\nyour code for {title}: {code}\n\nOr open this link:\n{link}\n\nCode and link work once and for 15 minutes.\nIf you did not ask for this, ignore this mail.\n"),
        ),
        "hu" => (
            format!("Belépési kód: {code}"),
            format!("Szia {name}!\n\nA belépési kódod ({title}): {code}\n\nVagy nyisd meg ezt a linket:\n{link}\n\nA kód és a link 15 percig, egyszer használható.\nHa nem te kérted, hagyd figyelmen kívül ezt a levelet.\n"),
        ),
        _ => (
            format!("Dein Anmeldecode: {code}"),
            format!("Hallo {name}\n\nDein Code für {title}: {code}\n\nOder öffne diesen Link:\n{link}\n\nCode und Link gelten einmal und 15 Minuten.\nFalls du das nicht angefordert hast, ignoriere diese Mail.\n"),
        ),
    }
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

const FONT: &str = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO: &str = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
// (light, dark), the same palette as the weekly teaser mail
const PAGE: (&str, &str) = ("#f1f3f5", "#0f1115");
const CARD: (&str, &str) = ("#ffffff", "#161920");
const INK: (&str, &str) = ("#16181d", "#e9ecf1");
const STONE: (&str, &str) = ("#626772", "#969ca8");
const RULE: (&str, &str) = ("#e6e8ec", "#23262d");
const CODE_BG: (&str, &str) = ("#f6f7f9", "#1d2029");
const CTA: (&str, &str) = ("#d13b2e", "#ff6b5a");
const CTA_INK: (&str, &str) = ("#ffffff", "#16181d");

/// The HTML part of the sign-in mail: the code large, a real button, the link as a fallback, light and dark.
pub fn signin_html(lang: &str, title: &str, name: &str, code: &str, link: &str) -> String {
    let (hello, lead, or_btn, btn, fallback, valid, ignore, html_lang) = match lang {
        "en" => ("Hi", "Here is your code to read", "or sign in with one tap:", "Sign in", "Button not working? Open this link:", "The code and the button work once and for 15 minutes.", "Did not ask for this? Just ignore this mail.", "en"),
        "hu" => ("Szia", "A belépési kódod ehhez:", "vagy lépj be egy koppintással:", "Belépés", "Nem működik a gomb? Nyisd meg ezt a linket:", "A kód és a gomb 15 percig, egyszer használható.", "Ha nem te kérted, hagyd figyelmen kívül ezt a levelet.", "hu"),
        _ => ("Hallo", "Hier ist dein Code für", "oder melde dich mit einem Tipp an:", "Jetzt anmelden", "Knopf geht nicht? Öffne diesen Link:", "Code und Knopf gelten einmal und 15 Minuten.", "Nicht von dir? Dann ignoriere diese Mail einfach.", "de"),
    };
    let (title, name, link_e) = (esc(title), esc(name), esc(link));
    let lead = if lang == "hu" { format!("{lead} <b>{title}</b>") } else { format!("{lead} <b>{title}</b>:") };
    let f = |size: u32, line: u32, weight: u32, colour: &str| format!("font-family:{FONT};font-size:{size}px;line-height:{line}px;font-weight:{weight};color:{colour}");
    format!(
        r#"<!doctype html>
<html lang="{html_lang}" xmlns="http://www.w3.org/1999/xhtml"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>{title}</title>
<style>
 body{{margin:0;padding:0;background-color:{p0}}}
 @media (prefers-color-scheme:dark){{
  .bg{{background-color:{p1}!important}} .card{{background-color:{c1}!important}} .ink{{color:{i1}!important}}
  .mut{{color:{s1}!important}} .rule{{border-color:{r1}!important}} .code{{background-color:{k1}!important;color:{i1}!important;border-color:{r1}!important}}
  .btn{{background-color:{b1}!important;color:{bi1}!important;border-color:{b1}!important}} .lnk{{color:{s1}!important}}
 }}
 [data-ogsc] .ink{{color:{i1}!important}} [data-ogsc] .mut{{color:{s1}!important}} [data-ogsb] .bg{{background-color:{p1}!important}} [data-ogsb] .card{{background-color:{c1}!important}}
 @media screen and (max-width:620px){{ .outer{{padding:0!important}} .shell{{border-radius:0!important}} .pad{{padding-left:22px!important;padding-right:22px!important}} }}
</style></head>
<body class="bg" style="margin:0;padding:0;background-color:{p0}">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:{p0}">{code} – {title}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" bgcolor="{p0}" style="width:100%;background-color:{p0}"><tr><td align="center" class="outer" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="card shell" bgcolor="{c0}" style="width:100%;max-width:520px;background-color:{c0};border-radius:12px">
 <tr><td class="pad" style="padding:32px 36px 8px">
  <p class="mut" style="margin:0 0 18px;{brand_f};letter-spacing:.04em;text-transform:uppercase">{title}</p>
  <h1 class="ink" style="margin:0 0 8px;{h1_f}">{hello} {name}</h1>
  <p class="ink" style="margin:0 0 20px;{p_f}">{lead}</p>
 </td></tr>
 <tr><td class="pad" style="padding:0 36px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" class="code" bgcolor="{k0}" style="background-color:{k0};border:1px solid {r0};border-radius:10px;padding:18px 8px 18px calc(8px + .3em);font-family:{MONO};font-size:36px;line-height:40px;font-weight:700;letter-spacing:.3em;color:{i0}">{code}</td></tr></table>
 </td></tr>
 <tr><td class="pad" style="padding:22px 36px 8px">
  <p class="mut" style="margin:0 0 12px;{small_f}">{or_btn}</p>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="btn" bgcolor="{b0}" style="background-color:{b0};border-radius:8px">
   <a href="{link_e}" class="btn" style="display:inline-block;background-color:{b0};border:1px solid {b0};border-radius:8px;padding:14px 26px;{btn_f};text-decoration:none">{btn}</a></td></tr></table>
 </td></tr>
 <tr><td class="pad" style="padding:18px 36px 28px">
  <p class="mut" style="margin:0 0 4px;{tiny_f}">{fallback}</p>
  <p style="margin:0;{tiny_f};word-break:break-all"><a href="{link_e}" class="lnk" style="color:{s0};text-decoration:underline">{link_e}</a></p>
 </td></tr>
 <tr><td class="pad card rule" style="padding:18px 36px 26px;border-top:1px solid {r0}">
  <p class="mut" style="margin:0 0 4px;{tiny_f}">{valid}</p>
  <p class="mut" style="margin:0;{tiny_f}">{ignore}</p>
 </td></tr>
</table>
</td></tr></table>
</body></html>"#,
        p0 = PAGE.0, p1 = PAGE.1, c0 = CARD.0, c1 = CARD.1, i0 = INK.0, i1 = INK.1, s0 = STONE.0, s1 = STONE.1,
        r0 = RULE.0, r1 = RULE.1, k0 = CODE_BG.0, k1 = CODE_BG.1, b0 = CTA.0, b1 = CTA.1, bi1 = CTA_INK.1,
        brand_f = f(13, 18, 600, STONE.0), h1_f = f(26, 32, 700, INK.0), p_f = f(17, 26, 400, INK.0),
        small_f = f(15, 22, 400, STONE.0), tiny_f = f(13, 19, 400, STONE.0), btn_f = f(17, 20, 600, CTA_INK.0),
    )
}
