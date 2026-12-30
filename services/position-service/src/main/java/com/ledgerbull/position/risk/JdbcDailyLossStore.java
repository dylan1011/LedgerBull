package com.ledgerbull.position.risk;

import java.sql.Date;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** Phase 12: {@link DailyLossWindow.Store} on the {@code daily_realized_pnl} table (Flyway V9). */
@Component
public class JdbcDailyLossStore implements DailyLossWindow.Store {

    // Looked up on first use, so contexts without a database (unit tests) still start.
    private final ObjectProvider<JdbcTemplate> jdbcProvider;

    public JdbcDailyLossStore(ObjectProvider<JdbcTemplate> jdbcProvider) {
        this.jdbcProvider = jdbcProvider;
    }

    private JdbcTemplate jdbc() {
        return jdbcProvider.getObject();
    }

    @Override
    public Optional<Long> start(String symbol, LocalDate day) {
        List<Long> rows = jdbc().queryForList(
                "select start_realized from daily_realized_pnl where symbol = ? and trading_day = ?",
                Long.class, symbol, Date.valueOf(day));
        return rows.stream().findFirst();
    }

    @Override
    public Optional<Long> lastBefore(String symbol, LocalDate day) {
        List<Long> rows = jdbc().queryForList(
                "select last_realized from daily_realized_pnl where symbol = ? and trading_day < ? "
                        + "order by trading_day desc limit 1",
                Long.class, symbol, Date.valueOf(day));
        return rows.stream().findFirst();
    }

    @Override
    public void insertIfAbsent(String symbol, LocalDate day, long start, long last) {
        jdbc().update(
                "insert into daily_realized_pnl (symbol, trading_day, start_realized, last_realized) "
                        + "values (?, ?, ?, ?) on conflict (symbol, trading_day) do nothing",
                symbol, Date.valueOf(day), start, last);
    }

    @Override
    public void updateLast(String symbol, LocalDate day, long last) {
        jdbc().update(
                "update daily_realized_pnl set last_realized = ?, updated_at = now() "
                        + "where symbol = ? and trading_day = ?",
                last, symbol, Date.valueOf(day));
    }
}
