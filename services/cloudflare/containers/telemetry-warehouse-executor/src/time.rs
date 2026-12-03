pub(crate) fn normalized_event_date(input: Option<&str>) -> Option<String> {
    let value = input?.trim();
    parse_event_date(value)?;
    Some(value.to_string())
}

/// First millisecond of the UTC day `yyyy-MM-dd`.
pub(crate) fn utc_day_start_millis(value: &str) -> Option<i64> {
    let (year, month, day) = parse_event_date(value.trim())?;
    Some(days_from_civil(year, month, day) * 86_400_000)
}

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's
/// `days_from_civil`, valid for every positive year we accept).
fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = (year - era * 400) as i64;
    let month_prime = if month > 2 { month - 3 } else { month + 9 } as i64;
    let day_of_year = (153 * month_prime + 2) / 5 + day as i64 - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era as i64 * 146_097 + day_of_era - 719_468
}

fn parse_event_date(value: &str) -> Option<(i32, u32, u32)> {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || !bytes[0..4].iter().all(|byte| byte.is_ascii_digit())
        || bytes[4] != b'-'
        || !bytes[5..7].iter().all(|byte| byte.is_ascii_digit())
        || bytes[7] != b'-'
        || !bytes[8..10].iter().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let year = value[0..4].parse::<i32>().ok()?;
    let month = value[5..7].parse::<u32>().ok()?;
    let day = value[8..10].parse::<u32>().ok()?;
    if !(1..=12).contains(&month) || day == 0 || day > days_in_month(year, month) {
        return None;
    }
    Some((year, month, day))
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn is_leap_year(year: i32) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalized_event_date_accepts_real_dates_and_trims_whitespace() {
        assert_eq!(
            normalized_event_date(Some(" 2024-02-29 ")),
            Some("2024-02-29".to_string())
        );
        assert_eq!(
            normalized_event_date(Some("2000-02-29")),
            Some("2000-02-29".to_string())
        );
    }

    #[test]
    fn normalized_event_date_rejects_invalid_calendar_dates() {
        assert_eq!(normalized_event_date(Some("2023-02-29")), None);
        assert_eq!(normalized_event_date(Some("2024-04-31")), None);
        assert_eq!(normalized_event_date(Some("2024-13-01")), None);
        assert_eq!(normalized_event_date(Some("20240713")), None);
        assert_eq!(normalized_event_date(None), None);
    }

    #[test]
    fn utc_day_start_millis_is_midnight_utc() {
        assert_eq!(utc_day_start_millis("1970-01-01"), Some(0));
        assert_eq!(utc_day_start_millis("2024-02-29"), Some(1_709_164_800_000));
        assert_eq!(utc_day_start_millis("2026-01-01"), Some(1_767_225_600_000));
        assert_eq!(utc_day_start_millis("2024-02-30"), None);
    }
}
