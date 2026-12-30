package com.ledgerbull.execution.client;

import com.ledgerbull.execution.web.dto.BookLevelResponse;
import com.ledgerbull.execution.web.dto.BookResponse;
import com.ledgerbull.execution.web.dto.CancelOrderResponse;
import com.ledgerbull.execution.web.dto.FillResponse;
import com.ledgerbull.execution.web.dto.SubmitOrderResponse;
import com.ledgerbull.execution.resilience.ResilienceProperties;
import com.ledgerbull.execution.service.PriceConverter;
import com.ledgerbull.execution.web.error.EngineTimeoutException;
import com.ledgerbull.execution.web.error.EngineUnavailableException;
import io.github.resilience4j.circuitbreaker.CallNotPermittedException;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationRegistry;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import ledgerbull.api.MatchingEngineGrpc;
import ledgerbull.api.MatchingEngineOuterClass;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;

/**
 * gRPC calls to the matching engine. Phase 9: every call has a deadline and goes through the
 * {@code matchingEngine} circuit breaker. When the breaker is OPEN calls fail at once with 503
 * instead of each waiting for a timeout. Submits are never retried here (a retry after a
 * timeout could place the order twice); the order id duplicate check is the safety net.
 */
@Component
public class MatchingEngineClient {

    private final MatchingEngineGrpc.MatchingEngineBlockingStub stub;
    private final CircuitBreaker breaker;
    private final long deadlineMs;
    // Phase 10: each call is an Observation, so it is both a timer (ledgerbull.engine.call) and a
    // span in the trace. Set by Spring; NOOP in unit tests that build the client by hand.
    private ObservationRegistry observations = ObservationRegistry.NOOP;

    public MatchingEngineClient(
            MatchingEngineGrpc.MatchingEngineBlockingStub stub,
            @Qualifier("matchingEngineBreaker") CircuitBreaker breaker,
            ResilienceProperties props) {
        this.stub = stub;
        this.breaker = breaker;
        this.deadlineMs = props.engineDeadlineMsOrDefault();
    }

    @Autowired(required = false)
    public void setObservationRegistry(ObservationRegistry observations) {
        this.observations = observations == null ? ObservationRegistry.NOOP : observations;
    }

    private MatchingEngineGrpc.MatchingEngineBlockingStub withDeadline() {
        return stub.withDeadlineAfter(deadlineMs, TimeUnit.MILLISECONDS);
    }

    /** Runs one RPC through the breaker and maps gRPC outages to our exceptions. */
    private <T> T guarded(String method, Supplier<T> rpc) {
        return Observation.createNotStarted("ledgerbull.engine.call", observations)
                .contextualName("engine " + method)
                .lowCardinalityKeyValue("method", method)
                .lowCardinalityKeyValue("rpc.system", "grpc")
                .observe(() -> guarded(rpc));
    }

    private <T> T guarded(Supplier<T> rpc) {
        try {
            return breaker.executeSupplier(() -> {
                try {
                    return rpc.get();
                } catch (StatusRuntimeException ex) {
                    if (ex.getStatus().getCode() == Status.Code.DEADLINE_EXCEEDED) {
                        throw new EngineTimeoutException(
                                "matching engine did not answer within " + deadlineMs + "ms (outcome unknown)", ex);
                    }
                    if (isUnreachable(ex)) {
                        throw new EngineUnavailableException("matching engine unreachable", ex);
                    }
                    throw ex;
                }
            });
        } catch (CallNotPermittedException ex) {
            throw new EngineUnavailableException("matching engine circuit open (failing fast, retry later)", ex);
        }
    }

    public CircuitBreaker.State breakerState() {
        return breaker.getState();
    }

    public EngineSubmitResult submitOrder(
            String orderId,
            String symbol,
            String side,
            String type,
            long priceTicks,
            long quantity) {
        return guarded("SubmitOrder", () -> {
            MatchingEngineOuterClass.SubmitOrderRequest.Builder builder =
                    MatchingEngineOuterClass.SubmitOrderRequest.newBuilder()
                            .setOrderId(orderId)
                            .setSymbol(symbol)
                            .setSide(parseSide(side))
                            .setType(parseType(type))
                            .setQuantity(quantity);

            if (type.equals("LIMIT")) {
                builder.setPrice(priceTicks);
            }

            MatchingEngineOuterClass.SubmitOrderResponse response = withDeadline().submitOrder(builder.build());
            return mapSubmitResult(response);
        });
    }

    public CancelOrderResponse cancelOrder(String orderId) {
        return guarded("CancelOrder", () -> {
            MatchingEngineOuterClass.CancelOrderResponse response = withDeadline().cancelOrder(
                    MatchingEngineOuterClass.CancelOrderRequest.newBuilder()
                            .setOrderId(orderId)
                            .build());
            return new CancelOrderResponse(response.getCancelled());
        });
    }

    public BookResponse queryBook(String symbol) {
        return guarded("QueryBook", () -> {
            MatchingEngineOuterClass.BookQueryResponse response = withDeadline().queryBook(
                    MatchingEngineOuterClass.BookQueryRequest.newBuilder()
                            .setSymbol(symbol)
                            .build());
            return new BookResponse(
                    mapLevels(response.getBidsList()),
                    mapLevels(response.getAsksList()));
        });
    }

    private static boolean isUnreachable(StatusRuntimeException ex) {
        Status.Code code = ex.getStatus().getCode();
        return code == Status.Code.UNAVAILABLE || code == Status.Code.UNKNOWN;
    }

    private static MatchingEngineOuterClass.Side parseSide(String side) {
        return side.equals("BUY")
                ? MatchingEngineOuterClass.Side.BUY
                : MatchingEngineOuterClass.Side.SELL;
    }

    private static MatchingEngineOuterClass.OrderType parseType(String type) {
        return type.equals("LIMIT")
                ? MatchingEngineOuterClass.OrderType.LIMIT
                : MatchingEngineOuterClass.OrderType.MARKET;
    }

    private static EngineSubmitResult mapSubmitResult(
            MatchingEngineOuterClass.SubmitOrderResponse response) {
        List<EngineFill> engineFills = response.getFillsList().stream()
                .map(fill -> new EngineFill(
                        fill.getTakerOrderId(),
                        fill.getMakerOrderId(),
                        fill.getSymbol(),
                        fill.getPrice(),
                        fill.getQuantity()))
                .toList();
        List<FillResponse> fills = engineFills.stream()
                .map(fill -> new FillResponse(
                        fill.takerOrderId(),
                        fill.makerOrderId(),
                        PriceConverter.fromTicks(fill.priceTicks()),
                        fill.quantity(),
                        fill.symbol()))
                .toList();
        SubmitOrderResponse apiResponse = new SubmitOrderResponse(
                fills,
                response.getRestingQuantity(),
                response.getAccepted(),
                response.getRejectReason());
        return new EngineSubmitResult(apiResponse, engineFills);
    }

    private static List<BookLevelResponse> mapLevels(List<MatchingEngineOuterClass.BookLevel> levels) {
        return levels.stream()
                .map(level -> new BookLevelResponse(
                        PriceConverter.fromTicks(level.getPrice()),
                        level.getQuantity()))
                .toList();
    }
}
