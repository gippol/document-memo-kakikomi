//! テキスト資料の文字コード判定とデコード。

/// テキスト資料のバイト列を文字コードを判定して文字列にする。
/// 1. BOM があればそれに従う（UTF-8 / UTF-16LE / UTF-16BE）
/// 2. UTF-8 として正しければ UTF-8
/// 3. それ以外は内容から推定（Shift_JIS・EUC-JP など）。ほぼ UTF-8 で一部だけ壊れている場合は UTF-8 のまま読む
pub(crate) fn decode_text(bytes: &[u8]) -> (String, &'static str) {
    use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
    use encoding_rs::Encoding;

    if let Some((enc, bom_len)) = Encoding::for_bom(bytes) {
        let (s, _) = enc.decode_without_bom_handling(&bytes[bom_len..]);
        return (s.into_owned(), enc.name());
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_owned(), encoding_rs::UTF_8.name());
    }
    // 一部だけ壊れた UTF-8（途中で切れた・1 バイト混入など）。
    // Shift_JIS などの文字列を UTF-8 として読むとほぼすべて不正になるので、正しく読めた非 ASCII 文字が十分多ければ UTF-8 とみなす
    let lossy = String::from_utf8_lossy(bytes);
    let (mut good, mut bad) = (0usize, 0usize);
    for c in lossy.chars() {
        match c {
            '\u{FFFD}' => bad += 1,
            c if !c.is_ascii() => good += 1,
            _ => {}
        }
    }
    if good >= bad * 4 {
        return (lossy.into_owned(), encoding_rs::UTF_8.name());
    }
    // ISO-2022-JP は 7 ビットなので UTF-8 として正しく、ここには来ない
    let mut det = EncodingDetector::new(Iso2022JpDetection::Deny);
    det.feed(bytes, true);
    let enc = det.guess(None, Utf8Detection::Allow);
    let (s, _) = enc.decode_without_bom_handling(bytes);
    (s.into_owned(), enc.name())
}

#[cfg(test)]
mod tests {
    use super::*;

    const JA: &str = "# 仕様書\n\nこれは日本語で書かれた資料です。文字コードを自動で判定して、正しく表示できることを確認します。\n";

    #[test]
    fn decode_text_utf8_and_bom() {
        assert_eq!(decode_text(JA.as_bytes()), (JA.to_string(), "UTF-8"));
        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice(JA.as_bytes());
        assert_eq!(decode_text(&bom), (JA.to_string(), "UTF-8"));
        let mut u16 = vec![0xFF, 0xFE];
        u16.extend(JA.encode_utf16().flat_map(|c| c.to_le_bytes()));
        assert_eq!(decode_text(&u16), (JA.to_string(), "UTF-16LE"));
    }

    #[test]
    fn decode_text_detects_japanese_legacy_encodings() {
        for enc in [encoding_rs::SHIFT_JIS, encoding_rs::EUC_JP] {
            let (bytes, _, _) = enc.encode(JA);
            assert_eq!(decode_text(&bytes), (JA.to_string(), enc.name()));
        }
    }

    #[test]
    fn decode_text_mostly_utf8_stays_utf8() {
        let mut bytes = JA.as_bytes().to_vec();
        bytes.push(0xFF);
        let (s, enc) = decode_text(&bytes);
        assert_eq!(enc, "UTF-8");
        assert!(s.starts_with(JA));
    }
}
