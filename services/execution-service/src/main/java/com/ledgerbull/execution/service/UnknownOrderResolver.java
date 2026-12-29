package com.ledgerbull.execution.service;

import com.ledgerbull.execution.client.MatchingEngineClient;
import com.ledgerbull.execution.entity.OrderEntity;
import com.ledgerbull.execution.repository.OrderRepository;
import com.ledgerbull.execution.web.dto.CancelOrderResponse;
import com.ledgerbull.execution.web.error.EngineUnavailableException;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Phase 9: settles orders whose submit timed out (status UNKNOWN). When the engine answers
 * again it asks the engine to cancel the order id:
 * <ul>
 *   <li>cancelled = it was resting on the book: now removed, status CANCELLED.</li>
 *   <li>not cancelled = it never arrived (or fully traded during the timeout): status REJECTED.</li>
 * </ul>
 * Cancelling instead of keeping keeps the book and our database in agreement. Known limit: if
 * the order fully traded during the timeout, those trade records were not saved here.
 */
@Component
public class UnknownOrderResolver {

    public static final String UNKNOWN = "UNKNOWN";
    private static final Logger log = LoggerFactory.getLogger(UnknownOrderResolver.class);

    private final OrderRepository orderRepository;
    private final MatchingEngineClient engineClient;

    public UnknownOrderResolver(OrderRepository orderRepository, MatchingEngineClient engineClient) {
        this.orderRepository = orderRepository;
        this.engineClient = engineClient;
    }

    @Scheduled(fixedDelayString = "${ledgerbull.resilience.unknown-check-ms:10000}")
    public void settleUnknownOrders() {
        settle();
    }

    /** Returns how many orders were settled this round. */
    public int settle() {
        List<OrderEntity> unknown = orderRepository.findTop100ByStatusOrderByIdAsc(UNKNOWN);
        int settled = 0;
        for (OrderEntity order : unknown) {
            CancelOrderResponse response;
            try {
                response = engineClient.cancelOrder(order.getOrderId());
            } catch (EngineUnavailableException ex) {
                log.info("Engine still unavailable; {} UNKNOWN order(s) wait for the next round", unknown.size());
                return settled;
            }
            order.setStatus(response.cancelled() ? "CANCELLED" : "REJECTED");
            orderRepository.save(order);
            settled++;
            log.warn("Settled UNKNOWN order {} -> {}", order.getOrderId(), order.getStatus());
        }
        return settled;
    }
}
