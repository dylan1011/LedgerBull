package com.ledgerbull.execution.resilience;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.execution.client.MatchingEngineClient;
import com.ledgerbull.execution.entity.OrderEntity;
import com.ledgerbull.execution.repository.OrderRepository;
import com.ledgerbull.execution.service.UnknownOrderResolver;
import com.ledgerbull.execution.web.dto.CancelOrderResponse;
import com.ledgerbull.execution.web.error.EngineUnavailableException;
import java.util.List;
import org.junit.jupiter.api.Test;

class UnknownOrderResolverTest {

    private static OrderEntity unknown(String id) {
        OrderEntity o = new OrderEntity();
        o.setOrderId(id);
        o.setStatus(UnknownOrderResolver.UNKNOWN);
        return o;
    }

    @Test
    void restingOrderIsCancelledAndMissingOneIsRejected() {
        OrderRepository repo = mock(OrderRepository.class);
        MatchingEngineClient engine = mock(MatchingEngineClient.class);
        OrderEntity resting = unknown("10");
        OrderEntity missing = unknown("11");
        when(repo.findTop100ByStatusOrderByIdAsc("UNKNOWN")).thenReturn(List.of(resting, missing));
        when(engine.cancelOrder("10")).thenReturn(new CancelOrderResponse(true));
        when(engine.cancelOrder("11")).thenReturn(new CancelOrderResponse(false));

        int settled = new UnknownOrderResolver(repo, engine).settle();

        assertEquals(2, settled);
        assertEquals("CANCELLED", resting.getStatus());
        assertEquals("REJECTED", missing.getStatus());
    }

    @Test
    void engineStillDownLeavesOrdersUnknown() {
        OrderRepository repo = mock(OrderRepository.class);
        MatchingEngineClient engine = mock(MatchingEngineClient.class);
        OrderEntity order = unknown("12");
        when(repo.findTop100ByStatusOrderByIdAsc("UNKNOWN")).thenReturn(List.of(order));
        when(engine.cancelOrder(anyString())).thenThrow(new EngineUnavailableException("circuit open", null));

        assertEquals(0, new UnknownOrderResolver(repo, engine).settle());
        assertEquals("UNKNOWN", order.getStatus());
        verify(repo, never()).save(any());
    }
}
