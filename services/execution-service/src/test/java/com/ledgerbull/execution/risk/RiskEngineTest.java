package com.ledgerbull.execution.risk;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.execution.client.MarketPriceClient;
import com.ledgerbull.execution.client.NetPositionResult;
import com.ledgerbull.execution.client.PositionClient;
import com.ledgerbull.execution.config.RiskProperties;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

/** Behavioural tests for every pre-trade check, including the Phase 5F kill switch. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class RiskEngineTest {

    private static final String SYM = "BTC-USD";
    private static final double MARKET = 70_000.0;

    @Mock
    private PositionClient positionClient;

    @Mock
    private MarketPriceClient marketPriceClient;

    private RiskEngine engine;

    private static RiskProperties limits(boolean failClosed) {
        return new RiskProperties(
                1000, 10_000, 100_000_000L, 10, 50_000, failClosed, "http://localhost:8083", 500, 2000);
    }

    @BeforeEach
    void setUp() {
        engine = new RiskEngine(limits(true), positionClient, marketPriceClient);
        when(marketPriceClient.getLatestHumanPrice(SYM)).thenReturn(Optional.of(MARKET));
        when(positionClient.getNetPosition(SYM)).thenReturn(NetPositionResult.available(0L));
    }

    private static void assertRejected(RiskDecision d, String fragment) {
        assertFalse(d.allowed(), "expected reject, got allow");
        assertTrue(d.reason().toLowerCase().contains(fragment.toLowerCase()),
                "reason '" + d.reason() + "' should mention '" + fragment + "'");
    }

    @Test
    void rejectsNonPositiveQuantity() {
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, 0L), "positive");
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, null), "positive");
    }

    @Test
    void rejectsOversizedOrderBeforeAnyRemoteCall() {
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, 1001L), "exceeds max 1000");
        verify(positionClient, never()).getNetPosition(anyString());
    }

    @Test
    void rejectsNotionalOverCap() {
        // 1000 × 200,000 = 200M > 100M cap
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", 200_000.0, 1000L), "notional");
    }

    @Test
    void limitOrderRequiresPositivePrice() {
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", null, 1L), "positive price");
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", -1.0, 1L), "positive price");
    }

    @Test
    void marketOrderFailsClosedWithoutMarketPrice() {
        when(marketPriceClient.getLatestHumanPrice(SYM)).thenReturn(Optional.empty());
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "MARKET", null, 1L), "market price unavailable");
    }

    @Test
    void failsClosedWhenPositionUnavailable() {
        when(positionClient.getNetPosition(SYM)).thenReturn(NetPositionResult.unavailable("down"));
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, 1L), "position data unavailable");
    }

    @Test
    void failsOpenOnlyWhenExplicitlyConfigured() {
        engine = new RiskEngine(limits(false), positionClient, marketPriceClient);
        when(positionClient.getNetPosition(SYM)).thenReturn(NetPositionResult.unavailable("down"));
        assertTrue(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, 1L).allowed());
    }

    @Test
    void killedSymbolIsHaltedEvenForTinyReducingOrder() {
        when(positionClient.getNetPosition(SYM))
                .thenReturn(NetPositionResult.available(5L, true, "loss limit breached"));
        assertRejected(engine.evaluateNewOrder(SYM, "SELL", "LIMIT", MARKET, 1L), "halted");
    }

    @Test
    void projectedPositionOverLimitRejected() {
        when(positionClient.getNetPosition(SYM)).thenReturn(NetPositionResult.available(9_500L));
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, 1000L), "projected position 10500");
    }

    @Test
    void projectedPositionExactlyAtLimitAllowed() {
        when(positionClient.getNetPosition(SYM)).thenReturn(NetPositionResult.available(9_000L));
        assertTrue(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, 1000L).allowed());
    }

    @Test
    void riskReducingOrderAllowedWhenAlreadyOverLimit() {
        // Long 12,014 vs cap 10,000: a SELL that leaves 11,014 is still over the cap but
        // strictly reduces exposure, so it must be allowed or the book can never be unwound.
        when(positionClient.getNetPosition(SYM)).thenReturn(NetPositionResult.available(12_014L));
        assertTrue(engine.evaluateNewOrder(SYM, "SELL", "LIMIT", MARKET, 1000L).allowed());
    }

    @Test
    void riskReducingOrderAllowedOnShortSideToo() {
        when(positionClient.getNetPosition(SYM)).thenReturn(NetPositionResult.available(-10_500L));
        assertTrue(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, 1000L).allowed());
        assertRejected(engine.evaluateNewOrder(SYM, "SELL", "LIMIT", MARKET, 1L), "projected position -10501");
    }

    @Test
    void reducesExposureRules() {
        assertTrue(RiskEngine.reducesExposure(12_014, 11_014));
        assertTrue(RiskEngine.reducesExposure(-10_500, -9_500));
        assertTrue(RiskEngine.reducesExposure(500, 0));
        assertFalse(RiskEngine.reducesExposure(12_014, 12_015));
        assertFalse(RiskEngine.reducesExposure(500, -11_000)); // sign flip is a new position
        assertFalse(RiskEngine.reducesExposure(0, 1));
        assertFalse(RiskEngine.reducesExposure(100, 100));
    }

    @Test
    void fatFingerRejectsLimitFarFromMarket() {
        // 60,000 vs 70,000 market = 14.3% away > 10% band
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", 60_000.0, 1L), "from market");
    }

    @Test
    void fatFingerFailsClosedWithoutMarketPrice() {
        when(marketPriceClient.getLatestHumanPrice(SYM)).thenReturn(Optional.empty());
        assertRejected(engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET, 1L), "market price unavailable");
    }

    @Test
    void fatFingerSkippedForMarketOrders() {
        assertTrue(engine.evaluateNewOrder(SYM, "BUY", "MARKET", null, 1L).allowed());
    }

    @Test
    void cleanLimitOrderAllowed() {
        RiskDecision d = engine.evaluateNewOrder(SYM, "BUY", "LIMIT", MARKET * 0.99, 5L);
        assertTrue(d.allowed(), d.reason());
        assertTrue(d.reason().isEmpty());
    }
}
