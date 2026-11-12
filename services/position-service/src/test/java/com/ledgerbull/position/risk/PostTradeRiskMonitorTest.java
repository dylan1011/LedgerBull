package com.ledgerbull.position.risk;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.position.config.RiskProperties;
import com.ledgerbull.position.entity.RiskEventEntity;
import com.ledgerbull.position.repository.RiskEventRepository;
import com.ledgerbull.position.service.SymbolRiskStatusService;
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
import org.springframework.transaction.PlatformTransactionManager;

/** Behavioural tests for 5E breach detection and the 5F kill-switch trip. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class PostTradeRiskMonitorTest {

    private static final String SYM = "BTC-USD";
    private static final long LIMIT_LOSS_TICKS = 50_000L * 100L; // max-realized-loss-usd in ticks
    private static final long BREACH = -(LIMIT_LOSS_TICKS + 100L);

    @Mock
    private RiskEventRepository riskEventRepository;

    @Mock
    private SymbolRiskStatusService symbolRiskStatusService;

    @Mock
    private PlatformTransactionManager transactionManager;

    private PostTradeRiskMonitor monitor;

    @BeforeEach
    void setUp() {
        monitor = new PostTradeRiskMonitor(
                new RiskProperties(10_000, 50_000, null),
                riskEventRepository,
                symbolRiskStatusService,
                transactionManager);
        when(riskEventRepository.findTopBySymbolAndEventTypeOrderByCreatedAtDesc(anyString(), anyString()))
                .thenReturn(Optional.empty());
    }

    private List<RiskEventEntity> savedEvents() {
        ArgumentCaptor<RiskEventEntity> captor = ArgumentCaptor.forClass(RiskEventEntity.class);
        verify(riskEventRepository, org.mockito.Mockito.atLeast(0)).save(captor.capture());
        return captor.getAllValues();
    }

    @Test
    void lossBreachRecordsEventAndTripsKillSwitch() {
        monitor.evaluateAfterFill(SYM, 0, BREACH);

        List<RiskEventEntity> events = savedEvents();
        assertEquals(1, events.size());
        assertEquals(PostTradeRiskMonitor.TYPE_LOSS_BREACH, events.get(0).getEventType());
        assertEquals(BREACH, events.get(0).getObservedValue());
        assertEquals(LIMIT_LOSS_TICKS, events.get(0).getLimitValue());
        verify(symbolRiskStatusService).tripKill(eq(SYM), anyString());
    }

    @Test
    void lossInsideLimitDoesNothing() {
        monitor.evaluateAfterFill(SYM, 0, -LIMIT_LOSS_TICKS); // exactly at limit is not a breach
        verify(riskEventRepository, never()).save(any());
        verify(symbolRiskStatusService, never()).tripKill(anyString(), anyString());
    }

    @Test
    void ongoingBreachDoesNotSpamEventsButKeepsKillTripped() {
        monitor.evaluateAfterFill(SYM, 0, BREACH);
        monitor.evaluateAfterFill(SYM, 0, BREACH);
        monitor.evaluateAfterFill(SYM, 0, BREACH - 10);

        assertEquals(1, savedEvents().size());
        verify(symbolRiskStatusService, times(3)).tripKill(eq(SYM), anyString());
    }

    @Test
    void materiallyWorseBreachRecordsAnotherEvent() {
        monitor.evaluateAfterFill(SYM, 0, BREACH);
        // 10% of limit = 500,000 ticks worse → new event
        monitor.evaluateAfterFill(SYM, 0, BREACH - LIMIT_LOSS_TICKS / 10);
        assertEquals(2, savedEvents().size());
    }

    @Test
    void recoveryThenRebreachIsANewTransition() {
        monitor.evaluateAfterFill(SYM, 0, BREACH);
        monitor.evaluateAfterFill(SYM, 0, 0);
        monitor.evaluateAfterFill(SYM, 0, BREACH);
        assertEquals(2, savedEvents().size());
    }

    @Test
    void positionBreachRecordedWithoutTrippingKill() {
        monitor.evaluateAfterFill(SYM, 10_001, 0);

        List<RiskEventEntity> events = savedEvents();
        assertEquals(1, events.size());
        assertEquals(PostTradeRiskMonitor.TYPE_POSITION_BREACH, events.get(0).getEventType());
        verify(symbolRiskStatusService, never()).tripKill(anyString(), anyString());
    }

    @Test
    void shortPositionBreachUsesAbsoluteValue() {
        monitor.evaluateAfterFill(SYM, -10_001, 0);
        assertEquals(PostTradeRiskMonitor.TYPE_POSITION_BREACH, savedEvents().get(0).getEventType());
    }

    @Test
    void seedsOpenBreachFromDatabaseOnFirstEvaluate() {
        RiskEventEntity existing = new RiskEventEntity();
        existing.setSymbol(SYM);
        existing.setEventType(PostTradeRiskMonitor.TYPE_LOSS_BREACH);
        existing.setObservedValue(BREACH);
        when(riskEventRepository.findTopBySymbolAndEventTypeOrderByCreatedAtDesc(SYM, PostTradeRiskMonitor.TYPE_LOSS_BREACH))
                .thenReturn(Optional.of(existing));

        monitor.evaluateAfterFill(SYM, 0, BREACH);

        verify(riskEventRepository, never()).save(any());
        verify(symbolRiskStatusService).tripKill(eq(SYM), anyString()); // kill is still enforced
    }

    @Test
    void persistenceFailureIsSwallowed() {
        when(riskEventRepository.save(any())).thenThrow(new RuntimeException("db down"));
        assertDoesNotThrow(() -> monitor.evaluateAfterFill(SYM, 0, BREACH));
        verify(transactionManager).rollback(any());
    }

    @Test
    void blankSymbolIgnored() {
        monitor.evaluateAfterFill("  ", 0, BREACH);
        monitor.evaluateAfterFill(null, 0, BREACH);
        verify(riskEventRepository, never()).save(any());
    }
}
