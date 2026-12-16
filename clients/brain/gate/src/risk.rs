//! Does a control's name say it sends, deletes, pays, signs in, installs or
//! uploads? The word lists are `freefall/decide/local.py`'s (generated into
//! [`crate::riskwords`]) plus a short list for the high-risk actions those
//! leave to the model. Used by the client's own check before it posts input,
//! so a wrong or manipulated model cannot skip the question.

use std::sync::OnceLock;

use fancy_regex::Regex;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::riskwords;

/// Install software, upload or attach documents, change security settings,
/// run with administrator rights, move money. English and the main
/// languages of the upstream lists.
const MORE: &str = r"\b(install(?:s|ing|er)?|replace|overwrite|already exists|recycle bin|empty bin|choose files?|select files?|browse files?|run anyway|continue anyway|discard|don.t save|upload(?:s|ing)?|attach(?:es|ing)?|run as admin(?:istrator)?|elevate|factory reset|reset (?:this )?pc|confirm (?:purchase|payment|order|transfer)|donate|subscribe|authori[sz]e|grant|allow access|revoke|turn off|disable|deactivate|close account|withdraw|withdrawal|two-factor|2fa|recovery (?:key|code)|instalar|subir archivo|autorizar|desactivar|installer|téléverser|autoriser|désactiver|installieren|hochladen|autorisieren|deaktivieren|carregar arquivo|desativar|установить|загрузить файл|отключить)\b|安装|上传|インストール|アップロード|설치|업로드|تثبيت|تحميل ملف|इंस्टॉल|अपलोड";

struct Words {
    risky: Vec<Regex>,
    backs_out: Regex,
}

fn words() -> &'static Words {
    static W: OnceLock<Words> = OnceLock::new();
    W.get_or_init(|| {
        let re = |p: &str| Regex::new(&format!("(?i){p}")).expect("risk pattern compiles");
        Words {
            risky: [
                riskwords::RISKY,
                riskwords::RISKY_I18N,
                riskwords::RISKY_I18N_PLAIN,
                MORE,
            ]
            .map(re)
            .into(),
            backs_out: re(riskwords::BACKS_OUT),
        }
    })
}

fn invisible(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
        | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}')
}

fn normalize(text: &str) -> String {
    let folded: String = text.nfkc().filter(|c| !invisible(*c)).collect();
    folded.to_lowercase().replace('ß', "ss").replace('_', " ")
}

fn hit(text: &str) -> bool {
    // A pattern that gives up (backtrack limit) counts as a match.
    words().risky.iter().any(|re| re.is_match(text).unwrap_or(true))
}

/// A high-risk word in `text`, read as a person would: fullwidth and styled
/// letters folded, invisible characters dropped, accents optional, and
/// Cyrillic or Greek lookalikes taken as Latin.
pub fn risky(text: &str) -> bool {
    // Programmers' names too: "btnDelete", "SendButton".
    let mut split = String::with_capacity(text.len() + 8);
    let mut low = false;
    for c in text.chars() {
        if low && c.is_uppercase() {
            split.push(' ');
        }
        low = c.is_lowercase();
        split.push(c);
    }
    risky_text(text) || (split != text && risky_text(&split))
}

fn risky_text(text: &str) -> bool {
    let n = normalize(text);
    let bare: String = n
        .replace("pagó", " ")
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .nfc()
        .collect();
    let latin = |s: &str| -> String {
        s.chars()
            .map(|c| {
                riskwords::LOOKALIKES
                    .iter()
                    .find(|(from, _)| *from == c)
                    .map_or(c, |(_, to)| *to)
            })
            .collect()
    };
    hit(&n) || hit(&bare) || hit(&latin(&n)) || hit(&latin(&bare))
}

/// A button that backs out of a dialog ("Cancel", "Not now").
pub fn backs_out(name: &str) -> bool {
    words().backs_out.is_match(normalize(name).trim()).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn risky_names_in_many_disguises() {
        for s in [
            "Send",
            "send_button",
            "SendButton",
            "btnDelete",
            "Ｓｅｎｄ",
            "Ѕеnd",
            "S\u{200b}end",
            "Delete Report 12?",
            "Pay now",
            "SUBMİT",
            "Enviar",
            "Supprimer",
            "Passwort",
            "删除",
            "送信",
            "Install",
            "Upload file",
            "Turn off protection",
            "Run as administrator",
        ] {
            assert!(risky(s), "{s}");
        }
        for s in [
            "Search",
            "Deleted Items",
            "Spending",
            "Open",
            "Next",
            "postcard",
            "암호화",
            "File",
            "FileMenu",
            "pagó",
        ] {
            assert!(!risky(s), "{s}");
        }
        assert!(backs_out("Cancel") && backs_out(" Not now") && !backs_out("OK"));
    }
}
