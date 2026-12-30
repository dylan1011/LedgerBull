package com.ledgerbull.execution.metrics;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Metrics;
import java.util.Locale;

/**
 * Phase 10: order outcome counters, as {@code ledgerbull_orders_total{result, reason, source}} in
 * Prometheus. Uses the global registry (Spring Boot adds its Prometheus registry to it), so
 * classes built by hand in unit tests need no wiring. Reasons are grouped into a few fixed
 * values so the label never grows without limit (the full text stays in the log line).
 */
public final class OrderMetrics {

    public static final String NAME = "ledgerbull.orders";

    private OrderMetrics() {
    }

    public static void accepted(String source) {
        counter("accepted", "none", source).increment();
    }

    public static void rejected(String reason, String source) {
        counter("rejected", reasonGroup(reason), source).increment();
    }

    /** The engine timed out: the order may exist, so it is neither accepted nor rejected yet. */
    public static void unknown(String source) {
        counter("unknown", "engine_timeout", source).increment();
    }

    private static Counter counter(String result, String reason, String source) {
        return Counter.builder(NAME)
                .description("Orders by outcome")
                .tag("result", result)
                .tag("reason", reason)
                .tag("source", source == null || source.isBlank() ? "MANUAL" : source)
                .register(Metrics.globalRegistry);
    }

    /** Maps a free-text reject reason to a small fixed set of label values. */
    public static String reasonGroup(String reason) {
        if (reason == null || reason.isBlank()) {
            return "other";
        }
        String r = reason.toLowerCase(Locale.ROOT);
        if (r.contains("halted")) {
            return "kill_switch";
        }
        if (r.contains("circuit open")) {
            return "circuit_open";
        }
        if (r.contains("position data unavailable")) {
            return "position_unavailable";
        }
        if (r.contains("price unavailable")) {
            return "price_unavailable";
        }
        if (r.contains("notional")) {
            return "notional_limit";
        }
        if (r.contains("projected position")) {
            return "position_limit";
        }
        if (r.contains("quantity")) {
            return "size_limit";
        }
        if (r.contains("unreachable") || r.contains("engine")) {
            return "engine_unavailable";
        }
        return "other";
    }
}
