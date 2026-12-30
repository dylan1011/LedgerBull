package com.ledgerbull.execution.service;

import com.ledgerbull.execution.client.EngineSubmitResult;
import com.ledgerbull.execution.client.MatchingEngineClient;
import com.ledgerbull.execution.entity.FillEntity;
import com.ledgerbull.execution.entity.OrderEntity;
import com.ledgerbull.execution.metrics.OrderMetrics;
import com.ledgerbull.execution.repository.FillRepository;
import com.ledgerbull.execution.repository.OrderRepository;
import com.ledgerbull.execution.risk.RiskDecision;
import com.ledgerbull.execution.risk.RiskEngine;
import com.ledgerbull.execution.web.error.EngineRejectedException;
import com.ledgerbull.execution.web.error.EngineTimeoutException;
import com.ledgerbull.execution.web.error.EngineUnavailableException;
import com.ledgerbull.execution.web.error.OrderCancelConflictException;
import com.ledgerbull.execution.web.error.OrderDuplicateException;
import com.ledgerbull.execution.web.error.OrderNotFoundException;
import com.ledgerbull.execution.web.error.OrderValidationException;
import com.ledgerbull.execution.web.dto.BookResponse;
import com.ledgerbull.execution.web.dto.FillPageResponse;
import com.ledgerbull.execution.web.dto.FillRecordResponse;
import com.ledgerbull.execution.web.dto.OrderDetailResponse;
import com.ledgerbull.execution.web.dto.OrderPageResponse;
import com.ledgerbull.execution.web.dto.OrderRequest;
import com.ledgerbull.execution.web.dto.SubmitOrderResponse;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;

@Service
public class ExecutionService {

    private static final Logger log = LoggerFactory.getLogger(ExecutionService.class);
    public static final int MAX_FILL_PAGE = 1000;

    private final OrderValidationService validationService;
    private final MatchingEngineClient engineClient;
    private final OrderRepository orderRepository;
    private final FillRepository fillRepository;
    private final OrderMatchPersistenceService matchPersistenceService;
    private final RiskEngine riskEngine;

    public ExecutionService(
            OrderValidationService validationService,
            MatchingEngineClient engineClient,
            OrderRepository orderRepository,
            FillRepository fillRepository,
            OrderMatchPersistenceService matchPersistenceService,
            RiskEngine riskEngine) {
        this.validationService = validationService;
        this.engineClient = engineClient;
        this.orderRepository = orderRepository;
        this.fillRepository = fillRepository;
        this.matchPersistenceService = matchPersistenceService;
        this.riskEngine = riskEngine;
    }

    public SubmitOrderResponse submitOrder(OrderRequest request) {
        OrderValidationService.ValidatedOrder validated = validationService.validate(request);
        OrderEntity savedOrder = saveNewOrder(validated);

        Double humanPrice =
                "LIMIT".equals(validated.type()) ? PriceConverter.fromTicks(validated.priceTicks()) : null;
        RiskDecision decision = riskEngine.evaluateNewOrder(
                validated.symbol(),
                validated.side(),
                validated.type(),
                humanPrice,
                validated.quantity());
        if (!decision.allowed()) {
            String reason = decision.reason() == null || decision.reason().isBlank()
                    ? "rejected by risk"
                    : decision.reason();
            markOrderRejected(savedOrder, reason);
            OrderMetrics.rejected(reason, validated.source());
            throw new EngineRejectedException(reason);
        }

        try {
            EngineSubmitResult result = engineClient.submitOrder(
                    validated.orderId(),
                    validated.symbol(),
                    validated.side(),
                    validated.type(),
                    validated.priceTicks(),
                    validated.quantity());
            if (!result.response().accepted()) {
                String reason = result.response().reject_reason();
                markOrderRejected(savedOrder, reason);
                OrderMetrics.rejected(reason, validated.source());
                throw new EngineRejectedException(
                        reason != null && !reason.isBlank() ? reason : "order rejected by matching engine");
            }
            matchPersistenceService.persistMatchResults(savedOrder, result.fills());
            OrderMetrics.accepted(validated.source());
            return result.response();
        } catch (EngineTimeoutException ex) {
            // Phase 9: the engine may have the order. Do not call it rejected; UnknownOrderResolver
            // settles it once the engine answers again.
            markOrderUnknown(savedOrder);
            OrderMetrics.unknown(validated.source());
            throw ex;
        } catch (EngineUnavailableException ex) {
            // Never reached the engine (connection refused or circuit open): safe to reject.
            markOrderRejected(savedOrder, ex.getMessage());
            OrderMetrics.rejected(ex.getMessage(), validated.source());
            throw ex;
        }
    }

    private OrderEntity saveNewOrder(OrderValidationService.ValidatedOrder validated) {
        if (orderRepository.findByOrderId(validated.orderId()).isPresent()) {
            throw new OrderDuplicateException("order_id already exists: " + validated.orderId());
        }
        OrderEntity entity = new OrderEntity();
        entity.setOrderId(validated.orderId());
        entity.setSymbol(validated.symbol());
        entity.setSide(validated.side());
        entity.setOrderType(validated.type());
        entity.setPrice(validated.type().equals("LIMIT") ? validated.priceTicks() : null);
        entity.setOriginalQuantity(validated.quantity());
        entity.setFilledQuantity(0L);
        entity.setRemainingQuantity(validated.quantity());
        entity.setStatus("NEW");
        entity.setSource(validated.source());
        return orderRepository.save(entity);
    }

    private void markOrderUnknown(OrderEntity order) {
        if (!"NEW".equals(order.getStatus())) {
            return;
        }
        order.setStatus(UnknownOrderResolver.UNKNOWN);
        orderRepository.save(order);
        log.warn("Order {} outcome UNKNOWN after engine timeout; will settle when the engine is back",
                order.getOrderId());
    }

    private void markOrderRejected(OrderEntity order, String reason) {
        if (!"NEW".equals(order.getStatus())) {
            return;
        }
        order.setStatus("REJECTED");
        orderRepository.save(order);
        if (reason != null && !reason.isBlank()) {
            log.info("Order {} rejected: {}", order.getOrderId(), reason);
        }
    }

    public OrderDetailResponse getOrder(String orderId) {
        validationService.validateCancelOrderId(orderId);
        OrderEntity order = orderRepository
                .findByOrderId(orderId)
                .orElseThrow(() -> new OrderNotFoundException("order not found: " + orderId));
        List<FillEntity> fills = fillRepository.findByOrderRefId(order.getId());
        return OrderResponseMapper.toDetail(order, fills);
    }

    public OrderPageResponse listOrders(String symbol, String status, Pageable pageable) {
        Page<OrderEntity> page = queryOrders(symbol, status, pageable);
        List<OrderDetailResponse> content = page.getContent().stream()
                .map(order -> OrderResponseMapper.toDetail(order, List.of()).withoutFills())
                .toList();
        return new OrderPageResponse(
                content,
                page.getNumber(),
                page.getSize(),
                page.getTotalElements(),
                page.getTotalPages());
    }

    public OrderDetailResponse cancelOrder(String orderId) {
        validationService.validateCancelOrderId(orderId);
        OrderEntity order = orderRepository
                .findByOrderId(orderId)
                .orElseThrow(() -> new OrderNotFoundException("order not found: " + orderId));

        String status = order.getStatus();
        if (!status.equals(OrderStatusTransitions.NEW) && !status.equals(OrderStatusTransitions.PARTIALLY_FILLED)) {
            throw new OrderCancelConflictException("cannot cancel order in status " + status);
        }

        var engineResponse = engineClient.cancelOrder(orderId);
        if (!engineResponse.cancelled()) {
            throw new OrderCancelConflictException("matching engine could not cancel order");
        }

        if (!OrderStatusTransitions.canTransition(status, OrderStatusTransitions.CANCELLED)) {
            throw new OrderCancelConflictException("cannot cancel order in status " + status);
        }

        order.setStatus(OrderStatusTransitions.CANCELLED);
        orderRepository.save(order);
        return OrderResponseMapper.toDetail(order, fillRepository.findByOrderRefId(order.getId()));
    }

    private Page<OrderEntity> queryOrders(String symbol, String status, Pageable pageable) {
        boolean hasSymbol = symbol != null && !symbol.isBlank();
        boolean hasStatus = status != null && !status.isBlank();
        if (hasSymbol && hasStatus) {
            return orderRepository.findBySymbolAndStatus(symbol.trim(), status.trim(), pageable);
        }
        if (hasSymbol) {
            return orderRepository.findBySymbol(symbol.trim(), pageable);
        }
        if (hasStatus) {
            return orderRepository.findByStatus(status.trim(), pageable);
        }
        return orderRepository.findAll(pageable);
    }

    /**
     * Bulk fill read for position-service: fills with id greater than {@code afterId}, oldest
     * first, at most {@code limit}. Two queries per page (fills, then their taker orders), no
     * per-order calls. The caller pages with {@code next_after_id} while {@code has_more}.
     */
    public FillPageResponse listFillsAfter(long afterId, int limit) {
        if (afterId < 0) {
            throw new OrderValidationException("after_id must be 0 or more");
        }
        if (limit < 1 || limit > MAX_FILL_PAGE) {
            throw new OrderValidationException("limit must be 1.." + MAX_FILL_PAGE);
        }
        // Ask for one extra row to know whether another page exists.
        List<FillEntity> rows = fillRepository.findByIdGreaterThanOrderByIdAsc(afterId, PageRequest.of(0, limit + 1));
        boolean hasMore = rows.size() > limit;
        List<FillEntity> page = hasMore ? rows.subList(0, limit) : rows;

        Set<Long> orderRefIds = page.stream().map(FillEntity::getOrderRefId).collect(Collectors.toSet());
        Map<Long, OrderEntity> ordersById = orderRepository.findAllById(orderRefIds).stream()
                .collect(Collectors.toMap(OrderEntity::getId, Function.identity()));

        List<FillRecordResponse> fills = page.stream()
                .map(fill -> {
                    OrderEntity taker = ordersById.get(fill.getOrderRefId());
                    return new FillRecordResponse(
                            fill.getId(),
                            fill.getTakerOrderId(),
                            fill.getMakerOrderId(),
                            fill.getSymbol(),
                            PriceConverter.fromTicks(fill.getFillPrice()),
                            fill.getFillQuantity(),
                            taker == null ? null : taker.getSide(),
                            fill.getCreatedAt().toString());
                })
                .toList();
        long nextAfterId = page.isEmpty() ? afterId : page.get(page.size() - 1).getId();
        return new FillPageResponse(fills, nextAfterId, hasMore);
    }

    public BookResponse queryBook(String symbol) {
        if (symbol == null || symbol.isBlank()) {
            throw new OrderValidationException("symbol is required");
        }
        return engineClient.queryBook(symbol.trim());
    }
}
