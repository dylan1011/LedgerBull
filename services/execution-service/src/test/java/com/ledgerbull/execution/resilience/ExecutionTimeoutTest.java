package com.ledgerbull.execution.resilience;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.ledgerbull.execution.client.MatchingEngineClient;
import com.ledgerbull.execution.entity.OrderEntity;
import com.ledgerbull.execution.repository.FillRepository;
import com.ledgerbull.execution.repository.OrderRepository;
import com.ledgerbull.execution.risk.RiskDecision;
import com.ledgerbull.execution.risk.RiskEngine;
import com.ledgerbull.execution.service.ExecutionService;
import com.ledgerbull.execution.service.OrderMatchPersistenceService;
import com.ledgerbull.execution.service.OrderValidationService;
import com.ledgerbull.execution.web.dto.OrderRequest;
import com.ledgerbull.execution.web.error.EngineTimeoutException;
import com.ledgerbull.execution.web.error.EngineUnavailableException;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** A timeout marks the order UNKNOWN (it may be on the book); a refused connection marks it REJECTED. */
class ExecutionTimeoutTest {

    private MatchingEngineClient engine;
    private ExecutionService service;
    private final AtomicReference<OrderEntity> saved = new AtomicReference<>();

    @BeforeEach
    void setUp() {
        OrderRepository orders = mock(OrderRepository.class);
        engine = mock(MatchingEngineClient.class);
        RiskEngine risk = mock(RiskEngine.class);
        when(orders.findByOrderId(anyString())).thenReturn(Optional.empty());
        when(orders.save(any(OrderEntity.class))).thenAnswer(inv -> {
            saved.set(inv.getArgument(0));
            return inv.getArgument(0);
        });
        when(risk.evaluateNewOrder(anyString(), anyString(), anyString(), any(), anyLong()))
                .thenReturn(RiskDecision.allow());
        service = new ExecutionService(new OrderValidationService(), engine, orders,
                mock(FillRepository.class), mock(OrderMatchPersistenceService.class), risk);
    }

    private static OrderRequest order() {
        return new OrderRequest("77", "BTC-USD", "BUY", "LIMIT", 100.0, 1L);
    }

    @Test
    void timeoutMarksOrderUnknown() {
        when(engine.submitOrder(anyString(), anyString(), anyString(), anyString(), anyLong(), anyLong()))
                .thenThrow(new EngineTimeoutException("timeout", null));
        assertThrows(EngineTimeoutException.class, () -> service.submitOrder(order()));
        assertEquals("UNKNOWN", saved.get().getStatus());
    }

    @Test
    void unreachableMarksOrderRejected() {
        when(engine.submitOrder(anyString(), anyString(), anyString(), anyString(), anyLong(), anyLong()))
                .thenThrow(new EngineUnavailableException("matching engine circuit open", null));
        assertThrows(EngineUnavailableException.class, () -> service.submitOrder(order()));
        assertEquals("REJECTED", saved.get().getStatus());
    }
}
