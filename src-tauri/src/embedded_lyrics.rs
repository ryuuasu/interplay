//! Read only lyric frames from a leading ID3v2.3/2.4 tag. Artwork and audio
//! are skipped by seeking, even on files with large covers.
use std::io::{Read, Seek, SeekFrom};

fn size(bytes: &[u8], syncsafe: bool) -> Option<u32> {
    let bytes: [u8; 4] = bytes.try_into().ok()?;
    if !syncsafe {
        return Some(u32::from_be_bytes(bytes));
    }
    if bytes.iter().any(|b| b & 128 != 0) {
        return None;
    }
    Some(bytes.into_iter().fold(0, |n, b| n << 7 | u32::from(b)))
}

pub(super) fn read(mut file: impl Read + Seek, file_len: u64) -> Option<String> {
    let mut header = [0; 10];
    file.read_exact(&mut header).ok()?;
    if &header[..3] != b"ID3" || !matches!(header[3], 3 | 4) || header[5] & 0x80 != 0 {
        return None;
    }
    let v4 = header[3] == 4;
    let mut left = size(&header[6..], true)?;
    if left > 16 * 1024 * 1024 || u64::from(left) + 10 > file_len {
        return None;
    }
    if header[5] & 0x40 != 0 {
        let mut bytes = [0; 4];
        file.read_exact(&mut bytes).ok()?;
        let extra = size(&bytes, v4)?.checked_sub(if v4 { 4 } else { 0 })?;
        left = left.checked_sub(4)?.checked_sub(extra)?;
        file.seek(SeekFrom::Current(extra.into())).ok()?;
    }

    let mut fallback = None;
    let mut budget = 256 * 1024u32;
    for _ in 0..256 {
        if left < 10 {
            break;
        }
        file.read_exact(&mut header).ok()?;
        let name = &header[..4];
        if name[0] == 0 {
            break;
        }
        let n = size(&header[4..8], v4)?;
        left = (left - 10).checked_sub(n)?;
        // Skip compressed, unsynchronised, encrypted and grouped frames.
        if !matches!(name, b"SYLT" | b"USLT") || header[9] != 0 || n > budget {
            file.seek(SeekFrom::Current(n.into())).ok()?;
            continue;
        }
        budget -= n;
        let mut frame = vec![0; n as usize];
        file.read_exact(&mut frame).ok()?;
        if let Some(text) = lyrics(&frame, name == b"SYLT") {
            if name == b"SYLT" {
                return Some(text);
            }
            // A second translation/commentary frame must not displace
            // the timed USLT of the same file. SYLT still wins outright.
            if fallback.is_none() || has_lrc(&text) {
                fallback = Some(text);
            }
        }
    }
    fallback
}

// UTF-16 terminators must be found on a code unit boundary, not just
// the first pair of zero bytes. A BOM may occur only in the descriptor.
fn string(bytes: &mut &[u8], encoding: &mut u8, terminated: bool) -> Option<String> {
    let width = if matches!(*encoding, 1 | 2) { 2 } else { 1 };
    let mut raw = *bytes;
    if terminated {
        let end = raw
            .chunks_exact(width)
            .position(|unit| unit.iter().all(|b| *b == 0))?
            * width;
        *bytes = &raw[end + width..];
        raw = &raw[..end];
    }
    if raw.is_empty() {
        return Some(String::new());
    }
    match *encoding {
        0 => Some(raw.iter().copied().map(char::from).collect()),
        3 => String::from_utf8(raw.to_vec()).ok(),
        1 | 2 => {
            if raw.starts_with(&[0xfe, 0xff]) || raw.starts_with(&[0xff, 0xfe]) {
                *encoding = if raw[0] == 0xff { 1 } else { 2 };
                raw = &raw[2..];
            }
            let codec = if *encoding == 1 {
                encoding_rs::UTF_16LE
            } else {
                encoding_rs::UTF_16BE
            };
            codec
                .decode_without_bom_handling_and_without_replacement(raw)
                .map(|s| s.into_owned())
        }
        _ => None,
    }
}

fn has_lrc(text: &str) -> bool {
    text.lines().any(|line| {
        let Some((m, s)) = line
            .trim_start()
            .strip_prefix(['[', '<'])
            .and_then(|l| l.split_once(':'))
        else {
            return false;
        };
        m.parse::<u16>().is_ok()
            && s.get(..2)
                .is_some_and(|s| s.parse::<u8>().is_ok_and(|s| s < 60))
            && s.contains([']', '>'])
    })
}

fn lyrics(frame: &[u8], synced: bool) -> Option<String> {
    let mut encoding = *frame.first()?;
    let mut bytes = frame.get((if synced { 6 } else { 4 })..)?;
    string(&mut bytes, &mut encoding, true)?;
    if !synced {
        let raw = string(&mut bytes, &mut encoding, false)?;
        let text = raw.trim_matches(['\0', '\u{feff}']).trim();
        return (!text.is_empty() && !text.contains('\0')).then(|| text.to_owned());
    }
    if frame[4] != 2 || !matches!(frame[5], 0..=2) {
        return None; // MPEG frame indices are not milliseconds.
    }

    let mut lrc = String::new();
    let mut previous = 0;
    let mut line_start = 0;
    let mut newline = true;
    while !bytes.is_empty() {
        let part = string(&mut bytes, &mut encoding, true)?;
        let ms = size(bytes.get(..4)?, false)?;
        bytes = &bytes[4..];
        if ms < previous || ms > 86_400_000 || lrc.len() > 128 * 1024 {
            return None;
        }
        let stamp = format!("{:02}:{:02}.{:03}", ms / 60_000, ms / 1000 % 60, ms % 1000);
        let word = part.trim();
        if word.is_empty() {
            if !newline {
                lrc.push_str(&format!("<{stamp}>"));
            }
            newline = true;
        } else {
            // SYLT whitespace belongs to the following word. Keep syllables
            // adjacent and preserve the original millisecond boundaries.
            let phrase =
                !part.starts_with(char::is_whitespace) && word.contains(char::is_whitespace);
            if newline
                || phrase
                || part.starts_with(['\n', '\r'])
                || ms - previous > 2500
                || (ms - line_start >= 6500 && part.starts_with(char::is_whitespace))
            {
                if !lrc.is_empty() {
                    lrc.push('\n');
                }
                lrc.push_str(&format!("[{stamp}]"));
                line_start = ms;
            } else {
                if part.starts_with(char::is_whitespace) && !lrc.ends_with(' ') {
                    lrc.push(' ');
                }
                lrc.push_str(&format!("<{stamp}>"));
            }
            lrc.push_str(&word.replace(['\r', '\n'], " "));
            newline = part.ends_with(['\r', '\n']);
            if !newline && part.ends_with(' ') {
                lrc.push(' ');
            }
        }
        previous = ms;
    }
    (!lrc.is_empty() && lrc.len() <= 128 * 1024).then_some(lrc)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scan(tag: &[u8]) -> Option<String> {
        read(std::io::Cursor::new(tag), tag.len() as u64)
    }

    #[test]
    fn skips_cover_prefers_sylt_and_preserves_syllables() {
        for version in [3, 4] {
            let mut tag = b"ID3\x04\0\0\0\0\0\0APIC\0\0\0\0\0\0".to_vec();
            tag[3] = version;
            tag[16..18].copy_from_slice(if version == 4 { &[1, 0] } else { &[0, 128] });
            tag.resize(148, 0);
            let uslt = b"\x03eng\0[00:01]fallback";
            let mut sylt = b"\x03rus\x02\x01\0".to_vec();
            for (s, ms) in [
                ("При", 1000u32),
                ("вет", 1220),
                (" мир", 1506),
                ("", 2100),
                ("\nРаз", 3200),
            ] {
                sylt.extend(s.as_bytes());
                sylt.push(0);
                sylt.extend(ms.to_be_bytes());
            }
            for (name, data) in [(b"USLT", uslt.as_slice()), (b"SYLT", sylt.as_slice())] {
                tag.extend(name);
                tag.extend([0, 0, 0, data.len() as u8, 0, 0]);
                tag.extend(data);
                let len = tag.len() - 10;
                tag[8] = (len >> 7) as u8;
                tag[9] = (len & 127) as u8;
            }
            assert_eq!(
                scan(&tag).as_deref(),
                Some("[00:01.000]При<00:01.220>вет <00:01.506>мир<00:02.100>\n[00:03.200]Раз")
            );
            for end in 0..tag.len() {
                assert!(scan(&tag[..end]).is_none());
            }
        }
    }

    #[test]
    fn accepts_utf16_and_plain_uslt_but_rejects_empty_or_unusable_timestamps() {
        let frame = b"\x01eng\x02\x01\xff\xfe\0\0A\0\0\0\0\0\x03\xe8";
        assert_eq!(lyrics(frame, true).as_deref(), Some("[00:01.000]A"));
        assert_eq!(
            lyrics(b"\x03eng\0[00:01.00]Test", false).as_deref(),
            Some("[00:01.00]Test")
        );
        assert_eq!(lyrics(b"\x03eng\0Plain\0", false).as_deref(), Some("Plain"));
        assert!(lyrics(b"\x03eng\0 \n\0", false).is_none());
        assert!(lyrics(b"\x03eng\x01\x01\0A\0\0\0\0\x01", true).is_none());
        assert!(lyrics(b"\x03eng\x02\x01\0A\0\0\0\0\x02B\0\0\0\0\x01", true).is_none());
        assert!(lyrics(b"\x03eng\x02\x01\0A\0\0\0", true).is_none());
    }

    #[test]
    fn timed_uslt_wins_over_plain_regardless_of_order() {
        let lrc = b"\x03eng\0[00:02.30]Test".as_slice();
        let plain = b"\x03eng\0Test".as_slice();
        for frames in [[lrc, plain], [plain, lrc]] {
            let mut tag = b"ID3\x04\0\0\0\0\0\0".to_vec();
            for frame in frames {
                tag.extend(b"USLT");
                tag.extend([0, 0, 0, frame.len() as u8, 0, 0]);
                tag.extend(frame);
            }
            tag[9] = (tag.len() - 10) as u8;
            assert_eq!(scan(&tag).as_deref(), Some("[00:02.30]Test"));
        }
    }

    #[test]
    fn whole_phrases_remain_line_timed() {
        let frame = b"\x03eng\x02\x01\0First line\0\0\0\0\0Next line\0\0\0\x07\xd0";
        assert_eq!(
            lyrics(frame, true).as_deref(),
            Some("[00:00.000]First line\n[00:02.000]Next line")
        );
    }
}
