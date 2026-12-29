package com.ledgerbull.position.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.position.client.MarketPriceClient;
import com.ledgerbull.position.entity.LotEntity;
import com.ledgerbull.position.entity.PositionEntity;
import com.ledgerbull.position.entity.ProcessedFillEntity;
import com.ledgerbull.position.entity.SymbolRiskStatusEntity;
import com.ledgerbull.position.repository.LotRepository;
import com.ledgerbull.position.repository.PositionRepository;
import com.ledgerbull.position.repository.ProcessedFillRepository;
import com.ledgerbull.position.risk.PostTradeRiskMonitor;
import com.ledgerbull.position.web.dto.PositionSummaryResponse;
import com.ledgerbull.position.web.dto.RecomputePositionsResponse;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

/**
 * FIFO realized-PnL math (long and short lots), chronological replay, and kill-state surfacing —
 * the arithmetic that must never drift.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class PositionServiceRecomputeTest {

    private static final String SYM = "BTC-USD";
    private static final OffsetDateTime T0 = OffsetDateTime.parse("2026-11-12T10:00:00Z");

    @Mock
    private ProcessedFillRepository processedFillRepository;

    @Mock
    private PositionRepository positionRepository;

    @Mock
    private LotRepository lotRepository;

    @Mock
    private MarketPriceClient marketPriceClient;

    @Mock
    private PostTradeRiskMonitor postTradeRiskMonitor;

    @Mock
    private SymbolRiskStatusService symbolRiskStatusService;

    private PositionService service;
    private final List<PositionEntity> savedPositions = new ArrayList<>();

    @BeforeEach
    void setUp() {
        service = new PositionService(
                processedFillRepository,
                positionRepository,
                lotRepository,
                marketPriceClient,
                postTradeRiskMonitor,
                symbolRiskStatusService);
        when(positionRepository.findBySymbol(anyString())).thenReturn(Optional.empty());
        when(positionRepository.findAll()).thenReturn(List.of());
        when(positionRepository.save(any(PositionEntity.class))).thenAnswer(inv -> {
            PositionEntity p = inv.getArgument(0);
            savedPositions.add(p);
            return p;
        });
        SymbolRiskStatusEntity active = new SymbolRiskStatusEntity();
        active.setSymbol(SYM);
        active.setStatus(SymbolRiskStatusEntity.STATUS_ACTIVE);
        when(symbolRiskStatusService.getOrDefaultActive(anyString())).thenReturn(active);
    }

    private static ProcessedFillEntity fill(long id, String side, long qty, long priceTicks, int secondsOffset) {
        ProcessedFillEntity f = new ProcessedFillEntity();
        f.setId(id);
        f.setSourceFillId("composite:" + id);
        f.setTakerOrderId("t" + id);
        f.setMakerOrderId("m" + id);
        f.setSymbol(SYM);
        f.setTakerSide(side);
        f.setFillQuantity(qty);
        f.setFillPrice(priceTicks);
        f.setFillCreatedAt(T0.plusSeconds(secondsOffset));
        return f;
    }

    @Test
    void fifoRealizedPnlConsumesOldestLotsFirst() {
        // BUY 5 @ 100.00, BUY 5 @ 110.00, SELL 7 @ 120.00
        // realized = 5×(120−100) + 2×(120−110) = 100 + 20 = 120.00 → 12000 ticks; net = 3
        when(processedFillRepository.findAll()).thenReturn(new ArrayList<>(List.of(
                fill(1, "BUY", 5, 10_000, 0),
                fill(2, "BUY", 5, 11_000, 1),
                fill(3, "SELL", 7, 12_000, 2))));

        RecomputePositionsResponse response = service.recomputePositions();

        assertEquals(1, response.positions().size());
        assertEquals(3L, response.positions().get(0).net_quantity());
        assertEquals(12_000L, response.positions().get(0).realized_pnl());
        assertEquals("120.00", response.positions().get(0).realized_pnl_human());
        verify(lotRepository).deleteAllInBatch();
        verify(postTradeRiskMonitor).evaluateAfterFill(SYM, 3L, 12_000L);

        ArgumentCaptor<List<LotEntity>> lots = ArgumentCaptor.forClass(List.class);
        verify(lotRepository).saveAll(lots.capture());
        assertEquals(2, lots.getValue().size());
        assertEquals(0L, lots.getValue().get(0).getRemainingQuantity()); // oldest fully consumed
        assertEquals(3L, lots.getValue().get(1).getRemainingQuantity());
    }

    @Test
    void replayFollowsFillTimestampNotInsertionOrder() {
        // Inserted out of order: the SELL has the lowest id but the latest timestamp.
        when(processedFillRepository.findAll()).thenReturn(new ArrayList<>(List.of(
                fill(1, "SELL", 5, 12_000, 5),
                fill(2, "BUY", 5, 10_000, 1))));

        RecomputePositionsResponse response = service.recomputePositions();

        assertEquals(0L, response.positions().get(0).net_quantity());
        assertEquals(10_000L, response.positions().get(0).realized_pnl()); // 5 × 20.00
    }

    @Test
    void oversellClosesLongThenOpensShortLot() {
        when(processedFillRepository.findAll()).thenReturn(new ArrayList<>(List.of(
                fill(1, "BUY", 5, 10_000, 0),
                fill(2, "SELL", 8, 12_000, 1))));

        RecomputePositionsResponse response = service.recomputePositions();

        assertEquals(-3L, response.positions().get(0).net_quantity());
        assertEquals(10_000L, response.positions().get(0).realized_pnl()); // 5 closed × 20.00

        ArgumentCaptor<List<LotEntity>> lots = ArgumentCaptor.forClass(List.class);
        verify(lotRepository).saveAll(lots.capture());
        assertEquals(2, lots.getValue().size());
        LotEntity shortLot = lots.getValue().get(1);
        assertEquals("SELL", shortLot.getSide());
        assertEquals(3L, shortLot.getRemainingQuantity());
        assertEquals(12_000L, shortLot.getPrice());
    }

    @Test
    void buyCoversShortAndRealizesPnl() {
        // SELL 4 @ 120.00 opens a short, BUY 4 @ 100.00 covers it: 4 × 20.00 = 80.00
        when(processedFillRepository.findAll()).thenReturn(new ArrayList<>(List.of(
                fill(1, "SELL", 4, 12_000, 0),
                fill(2, "BUY", 4, 10_000, 1))));

        RecomputePositionsResponse response = service.recomputePositions();

        assertEquals(0L, response.positions().get(0).net_quantity());
        assertEquals(8_000L, response.positions().get(0).realized_pnl());
        assertEquals("80.00", response.positions().get(0).realized_pnl_human());
    }

    @Test
    void shortCoveredAtHigherPriceIsALoss() {
        when(processedFillRepository.findAll()).thenReturn(new ArrayList<>(List.of(
                fill(1, "SELL", 2, 10_000, 0),
                fill(2, "BUY", 2, 11_000, 1))));

        RecomputePositionsResponse response = service.recomputePositions();

        assertEquals(-2_000L, response.positions().get(0).realized_pnl());
    }

    @Test
    void bigBuyFlipsShortIntoLong() {
        // SELL 3 @ 120.00, BUY 5 @ 110.00: covers 3 (+30.00), opens long 2 @ 110.00
        when(processedFillRepository.findAll()).thenReturn(new ArrayList<>(List.of(
                fill(1, "SELL", 3, 12_000, 0),
                fill(2, "BUY", 5, 11_000, 1))));

        RecomputePositionsResponse response = service.recomputePositions();

        assertEquals(2L, response.positions().get(0).net_quantity());
        assertEquals(3_000L, response.positions().get(0).realized_pnl());
        ArgumentCaptor<List<LotEntity>> lots = ArgumentCaptor.forClass(List.class);
        verify(lotRepository).saveAll(lots.capture());
        LotEntity longLot = lots.getValue().get(1);
        assertEquals("BUY", longLot.getSide());
        assertEquals(2L, longLot.getRemainingQuantity());
        assertEquals(11_000L, longLot.getPrice());
    }

    @Test
    void unrealizedPnlForShortLotGainsWhenPriceFalls() {
        PositionEntity row = new PositionEntity();
        row.setSymbol(SYM);
        row.setNetQuantity(-2L);
        row.setRealizedPnl(0L);
        when(positionRepository.findBySymbol(SYM)).thenReturn(Optional.of(row));
        when(marketPriceClient.getLatestPriceTicks(SYM)).thenReturn(Optional.of(11_000L));
        LotEntity lot = new LotEntity();
        lot.setSymbol(SYM);
        lot.setSide("SELL");
        lot.setRemainingQuantity(2L);
        lot.setPrice(12_000L);
        when(lotRepository.findBySymbolAndRemainingQuantityGreaterThanOrderBySequenceNoAsc(eq(SYM), eq(0L)))
                .thenReturn(List.of(lot));

        PositionSummaryResponse view = service.getPosition(SYM).orElseThrow();
        assertEquals(2_000L, view.unrealized_pnl()); // 2 × (120.00 − 110.00)
    }

    @Test
    void recomputeIsIdempotent() {
        List<ProcessedFillEntity> fills = List.of(
                fill(1, "BUY", 5, 10_000, 0),
                fill(2, "SELL", 5, 11_000, 1));
        when(processedFillRepository.findAll()).thenAnswer(inv -> new ArrayList<>(fills));

        RecomputePositionsResponse first = service.recomputePositions();
        RecomputePositionsResponse second = service.recomputePositions();

        assertEquals(first.positions().get(0).realized_pnl(), second.positions().get(0).realized_pnl());
        assertEquals(first.positions().get(0).net_quantity(), second.positions().get(0).net_quantity());
    }

    @Test
    void unknownTakerSideIsSkipped() {
        when(processedFillRepository.findAll()).thenReturn(new ArrayList<>(List.of(
                fill(1, "BUY", 5, 10_000, 0),
                fill(2, "HOLD", 5, 10_000, 1),
                fill(3, null, 5, 10_000, 2))));

        RecomputePositionsResponse response = service.recomputePositions();
        assertEquals(5L, response.positions().get(0).net_quantity());
    }

    @Test
    void getPositionSurfacesKilledStateEvenWithoutPositionRow() {
        SymbolRiskStatusEntity killed = new SymbolRiskStatusEntity();
        killed.setSymbol("ETH-USD");
        killed.setStatus(SymbolRiskStatusEntity.STATUS_KILLED);
        killed.setReason("loss limit breached");
        when(symbolRiskStatusService.getOrDefaultActive("ETH-USD")).thenReturn(killed);

        Optional<PositionSummaryResponse> view = service.getPosition("ETH-USD");

        assertTrue(view.isPresent());
        assertEquals("KILLED", view.get().risk_status());
        assertEquals(0L, view.get().net_quantity());
        assertNull(view.get().unrealized_pnl());
    }

    @Test
    void getPositionIs404WhenNoRowAndNotKilled() {
        assertTrue(service.getPosition("ETH-USD").isEmpty());
        assertTrue(service.getPosition("  ").isEmpty());
    }

    @Test
    void unrealizedPnlIsNullWhenPriceMissingNeverZero() {
        PositionEntity row = new PositionEntity();
        row.setSymbol(SYM);
        row.setNetQuantity(3L);
        row.setRealizedPnl(0L);
        when(positionRepository.findBySymbol(SYM)).thenReturn(Optional.of(row));
        when(marketPriceClient.getLatestPriceTicks(SYM)).thenReturn(Optional.empty());

        PositionSummaryResponse view = service.getPosition(SYM).orElseThrow();
        assertNull(view.unrealized_pnl());
        assertNull(view.current_price());
    }

    @Test
    void unrealizedPnlFromOpenLotsAtCurrentPrice() {
        PositionEntity row = new PositionEntity();
        row.setSymbol(SYM);
        row.setNetQuantity(3L);
        row.setRealizedPnl(0L);
        when(positionRepository.findBySymbol(SYM)).thenReturn(Optional.of(row));
        when(marketPriceClient.getLatestPriceTicks(SYM)).thenReturn(Optional.of(13_000L));
        LotEntity lot = new LotEntity();
        lot.setSymbol(SYM);
        lot.setRemainingQuantity(3L);
        lot.setPrice(11_000L);
        when(lotRepository.findBySymbolAndRemainingQuantityGreaterThanOrderBySequenceNoAsc(eq(SYM), eq(0L)))
                .thenReturn(List.of(lot));

        PositionSummaryResponse view = service.getPosition(SYM).orElseThrow();
        assertEquals(6_000L, view.unrealized_pnl()); // 3 × (130.00 − 110.00)
        assertEquals("60.00", view.unrealized_pnl_human());
    }
}
