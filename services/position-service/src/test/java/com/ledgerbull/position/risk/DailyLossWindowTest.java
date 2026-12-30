package com.ledgerbull.position.risk;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** Phase 12: the kill switch counts today's realized PnL, not all of it. */
class DailyLossWindowTest {

    private static final String SYM = "BTC-USD";

    /** In-memory stand-in for the daily_realized_pnl table. */
    static final class MapStore implements DailyLossWindow.Store {
        final Map<String, long[]> rows = new HashMap<>();

        private static String key(String s, LocalDate d) {
            return s + "|" + d;
        }

        @Override
        public Optional<Long> start(String s, LocalDate d) {
            return Optional.ofNullable(rows.get(key(s, d))).map(r -> r[0]);
        }

        @Override
        public Optional<Long> lastBefore(String s, LocalDate d) {
            return rows.entrySet().stream()
                    .filter(e -> e.getKey().startsWith(s + "|") && LocalDate.parse(e.getKey().split("\\|")[1]).isBefore(d))
                    .max(Map.Entry.comparingByKey())
                    .map(e -> e.getValue()[1]);
        }

        @Override
        public void insertIfAbsent(String s, LocalDate d, long start, long last) {
            rows.putIfAbsent(key(s, d), new long[] {start, last});
        }

        @Override
        public void updateLast(String s, LocalDate d, long last) {
            rows.get(key(s, d))[1] = last;
        }
    }

    private static Clock day(String isoDate) {
        return Clock.fixed(Instant.parse(isoDate + "T12:00:00Z"), ZoneOffset.UTC);
    }

    @Test
    void lossesFromYesterdayDoNotCountToday() {
        MapStore store = new MapStore();
        DailyLossWindow monday = new DailyLossWindow(store, day("2026-12-28"), "daily");
        assertThat(monday.windowPnl(SYM, 0)).isZero();
        assertThat(monday.windowPnl(SYM, -4_000_000)).isEqualTo(-4_000_000); // -40,000 USD on Monday

        DailyLossWindow tuesday = new DailyLossWindow(store, day("2026-12-29"), "daily");
        assertThat(tuesday.windowPnl(SYM, -4_100_000)).isEqualTo(-100_000);  // only Tuesday's -1,000 USD
    }

    @Test
    void theFirstFillOfTheDayCountsInFull() {
        MapStore store = new MapStore();
        new DailyLossWindow(store, day("2026-12-28"), "daily").windowPnl(SYM, -1_000_000);
        // Next day, the very first evaluation already includes a new -6,000,000 tick loss.
        long today = new DailyLossWindow(store, day("2026-12-29"), "daily").windowPnl(SYM, -7_000_000);
        assertThat(today).isEqualTo(-6_000_000);
    }

    @Test
    void totalModeKeepsTheOldBehaviour() {
        DailyLossWindow total = new DailyLossWindow(new MapStore(), day("2026-12-29"), "total");
        assertThat(total.isDaily()).isFalse();
        assertThat(total.windowPnl(SYM, -9_000_000)).isEqualTo(-9_000_000);
    }

    @Test
    void firstEverEvaluationStartsTheDayAtTheCurrentValue() {
        // Upgrade case: history from before this change is not counted against today.
        long pnl = new DailyLossWindow(new MapStore(), day("2026-12-29"), "daily").windowPnl(SYM, -5_195_551);
        assertThat(pnl).isZero();
    }
}
