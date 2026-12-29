package com.ledgerbull.execution;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

import com.ledgerbull.execution.client.MatchingEngineClient;
import com.ledgerbull.execution.entity.FillEntity;
import com.ledgerbull.execution.entity.OrderEntity;
import com.ledgerbull.execution.repository.FillRepository;
import com.ledgerbull.execution.repository.OrderRepository;
import com.ledgerbull.execution.risk.RiskEngine;
import com.ledgerbull.execution.service.ExecutionService;
import com.ledgerbull.execution.service.OrderMatchPersistenceService;
import com.ledgerbull.execution.service.OrderValidationService;
import com.ledgerbull.execution.web.dto.FillPageResponse;
import com.ledgerbull.execution.web.error.OrderValidationException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.data.domain.Pageable;

/** Bulk fills read: cursor paging, taker side from the owning order, input limits. */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class ExecutionFillsReadTest {

    @Mock
    private MatchingEngineClient engineClient;

    @Mock
    private OrderRepository orderRepository;

    @Mock
    private FillRepository fillRepository;

    @Mock
    private OrderMatchPersistenceService matchPersistenceService;

    @Mock
    private RiskEngine riskEngine;

    private ExecutionService service;

    @BeforeEach
    void setUp() {
        service = new ExecutionService(
                new OrderValidationService(),
                engineClient,
                orderRepository,
                fillRepository,
                matchPersistenceService,
                riskEngine);
    }

    private static FillEntity fill(long id, long orderRefId) {
        FillEntity f = new FillEntity();
        f.setId(id);
        f.setOrderRefId(orderRefId);
        f.setTakerOrderId("t" + orderRefId);
        f.setMakerOrderId("m" + id);
        f.setSymbol("BTC-USD");
        f.setFillPrice(10_500L);
        f.setFillQuantity(2L);
        f.setCreatedAt(OffsetDateTime.parse("2026-12-28T12:00:00Z").plusSeconds(id));
        return f;
    }

    private static OrderEntity order(long id, String side) {
        OrderEntity o = new OrderEntity();
        o.setId(id);
        o.setOrderId("t" + id);
        o.setSide(side);
        return o;
    }

    @Test
    void returnsPageWithTakerSideAndCursor() {
        when(fillRepository.findByIdGreaterThanOrderByIdAsc(eq(0L), any(Pageable.class)))
                .thenReturn(new ArrayList<>(List.of(fill(1, 10), fill(2, 11), fill(3, 10))));
        when(orderRepository.findAllById(any())).thenReturn(List.of(order(10, "BUY"), order(11, "SELL")));

        FillPageResponse page = service.listFillsAfter(0, 2);

        assertEquals(2, page.fills().size());
        assertTrue(page.has_more());
        assertEquals(2L, page.next_after_id());
        assertEquals(1L, page.fills().get(0).id());
        assertEquals("BUY", page.fills().get(0).taker_side());
        assertEquals("SELL", page.fills().get(1).taker_side());
        assertEquals(105.0, page.fills().get(0).price(), 0.0001);
    }

    @Test
    void lastPageHasNoMoreAndKeepsCursorWhenEmpty() {
        when(fillRepository.findByIdGreaterThanOrderByIdAsc(eq(7L), any(Pageable.class))).thenReturn(List.of());
        when(orderRepository.findAllById(any())).thenReturn(List.of());

        FillPageResponse page = service.listFillsAfter(7, 500);

        assertTrue(page.fills().isEmpty());
        assertFalse(page.has_more());
        assertEquals(7L, page.next_after_id());
    }

    @Test
    void missingOrderGivesNullSide() {
        when(fillRepository.findByIdGreaterThanOrderByIdAsc(eq(0L), any(Pageable.class)))
                .thenReturn(List.of(fill(1, 99)));
        when(orderRepository.findAllById(any())).thenReturn(List.of());

        assertNull(service.listFillsAfter(0, 10).fills().get(0).taker_side());
    }

    @Test
    void rejectsBadLimitsAndCursor() {
        assertThrows(OrderValidationException.class, () -> service.listFillsAfter(-1, 10));
        assertThrows(OrderValidationException.class, () -> service.listFillsAfter(0, 0));
        assertThrows(OrderValidationException.class, () -> service.listFillsAfter(0, 1001));
    }
}
