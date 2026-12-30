package com.ledgerbull.position.risk;

import java.time.Clock;
import java.time.LocalDate;
import java.util.Optional;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Phase 12: realized PnL inside the loss-limit window. With {@code ledgerbull.risk.loss-window:
 * daily} (the default) the kill switch looks at today's realized PnL (UTC day) instead of all
 * realized PnL since the start, so old losses stop counting against a new trading day.
 *
 * <p>How "today" is measured: realized PnL is cumulative, and it is evaluated after every fill.
 * The first evaluation of a day takes the previous day's last value as the day's start, so a loss
 * on the first fill of the day still counts. With no earlier day at all (first run after this
 * change), the current value is the start: losses from before the upgrade are not counted.
 */
@Component
public class DailyLossWindow {

    /** Storage for the per-day start and last values; JDBC in the app, a map in unit tests. */
    public interface Store {
        Optional<Long> start(String symbol, LocalDate day);

        Optional<Long> lastBefore(String symbol, LocalDate day);

        void insertIfAbsent(String symbol, LocalDate day, long start, long last);

        void updateLast(String symbol, LocalDate day, long last);
    }

    private final Store store;
    private final Clock clock;
    private final boolean daily;

    @Autowired
    public DailyLossWindow(Store store, @Value("${ledgerbull.risk.loss-window:daily}") String window) {
        this(store, Clock.systemUTC(), window);
    }

    DailyLossWindow(Store store, Clock clock, String window) {
        this.store = store;
        this.clock = clock;
        this.daily = !"total".equalsIgnoreCase(window == null ? "" : window.trim());
    }

    public boolean isDaily() {
        return daily;
    }

    /** Realized PnL (ticks) that counts against the loss limit right now. */
    public long windowPnl(String symbol, long totalRealized) {
        if (!daily) {
            return totalRealized;
        }
        LocalDate today = LocalDate.now(clock);
        Optional<Long> start = store.start(symbol, today);
        if (start.isEmpty()) {
            long dayStart = store.lastBefore(symbol, today).orElse(totalRealized);
            store.insertIfAbsent(symbol, today, dayStart, totalRealized);
            start = store.start(symbol, today); // another writer may have won the insert
        }
        store.updateLast(symbol, today, totalRealized);
        return totalRealized - start.orElse(totalRealized);
    }
}
