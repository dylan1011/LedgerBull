package com.ledgerbull.position.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.position.entity.RiskEventEntity;
import com.ledgerbull.position.entity.SymbolRiskStatusEntity;
import com.ledgerbull.position.repository.RiskEventRepository;
import com.ledgerbull.position.repository.SymbolRiskStatusRepository;
import java.time.OffsetDateTime;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/** Kill-switch state machine: ACTIVE --trip--> KILLED --manual reset--> ACTIVE, idempotent both ways. */
@ExtendWith(MockitoExtension.class)
class SymbolRiskStatusServiceTest {

    private static final String SYM = "BTC-USD";

    @Mock
    private SymbolRiskStatusRepository statusRepository;

    @Mock
    private RiskEventRepository riskEventRepository;

    private SymbolRiskStatusService service;

    @BeforeEach
    void setUp() {
        service = new SymbolRiskStatusService(statusRepository, riskEventRepository);
    }

    private static SymbolRiskStatusEntity killedRow() {
        SymbolRiskStatusEntity row = new SymbolRiskStatusEntity();
        row.setSymbol(SYM);
        row.setStatus(SymbolRiskStatusEntity.STATUS_KILLED);
        row.setReason("loss limit breached");
        row.setTrippedAt(OffsetDateTime.now());
        return row;
    }

    @Test
    void getOrDefaultActiveWhenNoRow() {
        when(statusRepository.findById(SYM)).thenReturn(Optional.empty());
        SymbolRiskStatusEntity row = service.getOrDefaultActive(" " + SYM + " ");
        assertEquals(SYM, row.getSymbol());
        assertEquals(SymbolRiskStatusEntity.STATUS_ACTIVE, row.getStatus());
        assertTrue(!row.isKilled());
    }

    @Test
    void tripKillCreatesKilledRowWithReasonAndTimestamp() {
        when(statusRepository.findById(SYM)).thenReturn(Optional.empty());

        service.tripKill(SYM, "realized pnl -60000.00");

        ArgumentCaptor<SymbolRiskStatusEntity> captor = ArgumentCaptor.forClass(SymbolRiskStatusEntity.class);
        verify(statusRepository).save(captor.capture());
        SymbolRiskStatusEntity saved = captor.getValue();
        assertEquals(SymbolRiskStatusEntity.STATUS_KILLED, saved.getStatus());
        assertEquals("realized pnl -60000.00", saved.getReason());
        assertNotNull(saved.getTrippedAt());
        assertTrue(saved.isKilled());
    }

    @Test
    void tripKillIsIdempotentWhenAlreadyKilled() {
        when(statusRepository.findById(SYM)).thenReturn(Optional.of(killedRow()));
        service.tripKill(SYM, "again");
        verify(statusRepository, never()).save(any());
    }

    @Test
    void tripKillIgnoresBlankSymbol() {
        service.tripKill("  ", "x");
        service.tripKill(null, "x");
        verify(statusRepository, never()).findById(any());
        verify(statusRepository, never()).save(any());
    }

    @Test
    void resetKillClearsStateAndWritesAuditEvent() {
        when(statusRepository.findById(SYM)).thenReturn(Optional.of(killedRow()));

        SymbolRiskStatusEntity result = service.resetKill(SYM);

        assertEquals(SymbolRiskStatusEntity.STATUS_ACTIVE, result.getStatus());
        assertNull(result.getReason());
        assertNotNull(result.getResetAt());
        verify(statusRepository).save(result);

        ArgumentCaptor<RiskEventEntity> audit = ArgumentCaptor.forClass(RiskEventEntity.class);
        verify(riskEventRepository).save(audit.capture());
        assertEquals(SymbolRiskStatusService.TYPE_KILL_RESET, audit.getValue().getEventType());
        assertEquals(SYM, audit.getValue().getSymbol());
        assertTrue(audit.getValue().getDetail().contains("was KILLED"));
    }

    @Test
    void resetKillOnActiveSymbolIsNoOpWithoutAudit() {
        when(statusRepository.findById(SYM)).thenReturn(Optional.empty());

        SymbolRiskStatusEntity result = service.resetKill(SYM);

        assertEquals(SymbolRiskStatusEntity.STATUS_ACTIVE, result.getStatus());
        verify(statusRepository, never()).save(any());
        verify(riskEventRepository, never()).save(any());
    }
}
