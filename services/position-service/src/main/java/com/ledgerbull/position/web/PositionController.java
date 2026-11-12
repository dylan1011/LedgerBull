package com.ledgerbull.position.web;

import com.ledgerbull.position.config.RiskProperties;
import com.ledgerbull.position.entity.ProcessedFillEntity;
import com.ledgerbull.position.entity.SymbolRiskStatusEntity;
import com.ledgerbull.position.repository.ProcessedFillRepository;
import com.ledgerbull.position.service.FillIngestionService;
import com.ledgerbull.position.service.PositionService;
import com.ledgerbull.position.service.SymbolRiskStatusService;
import com.ledgerbull.position.web.dto.IngestFillsResponse;
import com.ledgerbull.position.web.dto.LotResponse;
import com.ledgerbull.position.web.dto.PositionSummaryResponse;
import com.ledgerbull.position.web.dto.ProcessedFillResponse;
import com.ledgerbull.position.web.dto.RecomputePositionsResponse;
import com.ledgerbull.position.web.dto.RiskResetRequest;
import com.ledgerbull.position.web.dto.RiskStatusResponse;
import jakarta.annotation.PostConstruct;
import java.security.MessageDigest;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/positions")
public class PositionController {

    private static final Logger log = LoggerFactory.getLogger(PositionController.class);

    /** Header carrying the kill-switch reset secret when {@code ledgerbull.risk.admin-token} is set. */
    public static final String ADMIN_TOKEN_HEADER = "X-Risk-Admin-Token";

    private final FillIngestionService fillIngestionService;
    private final PositionService positionService;
    private final ProcessedFillRepository processedFillRepository;
    private final SymbolRiskStatusService symbolRiskStatusService;
    private final RiskProperties riskProperties;

    public PositionController(
            FillIngestionService fillIngestionService,
            PositionService positionService,
            ProcessedFillRepository processedFillRepository,
            SymbolRiskStatusService symbolRiskStatusService,
            RiskProperties riskProperties) {
        this.fillIngestionService = fillIngestionService;
        this.positionService = positionService;
        this.processedFillRepository = processedFillRepository;
        this.symbolRiskStatusService = symbolRiskStatusService;
        this.riskProperties = riskProperties;
    }

    @PostConstruct
    void warnIfResetUnprotected() {
        if (!riskProperties.adminTokenConfigured()) {
            log.warn(
                    "ledgerbull.risk.admin-token is not set: POST /api/positions/{{symbol}}/risk/reset is "
                            + "UNAUTHENTICATED. Acceptable for local dev only; set RISK_ADMIN_TOKEN before exposing.");
        }
    }

    @PostMapping("/ingest-fills")
    public ResponseEntity<IngestFillsResponse> ingestFills() {
        return ResponseEntity.ok(fillIngestionService.ingestFills());
    }

    @PostMapping("/recompute")
    public ResponseEntity<RecomputePositionsResponse> recomputePositions() {
        return ResponseEntity.ok(positionService.recomputePositions());
    }

    @GetMapping
    public ResponseEntity<List<PositionSummaryResponse>> listPositions() {
        return ResponseEntity.ok(positionService.listPositions());
    }

    @GetMapping("/{symbol}")
    public ResponseEntity<PositionSummaryResponse> getPosition(@PathVariable String symbol) {
        return positionService
                .getPosition(symbol)
                .map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.notFound().build());
    }

    /**
     * Deliberate manual kill-switch reset (Phase 5F). Requires {@code {"confirm": true}} so it
     * cannot be tripped by accident, and the admin token header when one is configured.
     * Never auto-resets when loss recovers. Idempotent on an ACTIVE symbol.
     */
    @PostMapping("/{symbol}/risk/reset")
    public ResponseEntity<?> resetRisk(
            @PathVariable String symbol,
            @RequestHeader(value = ADMIN_TOKEN_HEADER, required = false) String adminToken,
            @RequestBody(required = false) RiskResetRequest body) {
        if (symbol == null || symbol.isBlank()) {
            return ResponseEntity.badRequest().body(new ErrorBody("symbol is required"));
        }
        if (riskProperties.adminTokenConfigured() && !tokenMatches(adminToken)) {
            log.warn("Kill-switch reset for {} rejected: missing or invalid {}", symbol, ADMIN_TOKEN_HEADER);
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                    .body(new ErrorBody("valid " + ADMIN_TOKEN_HEADER + " header is required"));
        }
        if (body == null || !Boolean.TRUE.equals(body.confirm())) {
            return ResponseEntity.badRequest()
                    .body(new ErrorBody("confirm:true is required to reset the kill switch"));
        }
        SymbolRiskStatusEntity status = symbolRiskStatusService.resetKill(symbol.trim());
        return ResponseEntity.ok(toRiskStatus(status));
    }

    @GetMapping("/{symbol}/lots")
    public ResponseEntity<List<LotResponse>> listLots(@PathVariable String symbol) {
        return ResponseEntity.ok(positionService.listLots(symbol));
    }

    @GetMapping("/processed-fills")
    public ResponseEntity<List<ProcessedFillResponse>> listProcessedFills(
            @RequestParam(required = false) String symbol) {
        List<ProcessedFillEntity> fills = symbol == null || symbol.isBlank()
                ? processedFillRepository.findAllByOrderByIngestedAtDesc()
                : processedFillRepository.findBySymbol(symbol.trim());
        return ResponseEntity.ok(fills.stream().map(this::toResponse).toList());
    }

    /** Constant-time comparison so the token cannot be guessed byte-by-byte via timing. */
    private boolean tokenMatches(String presented) {
        if (presented == null) {
            return false;
        }
        byte[] expected = riskProperties.adminToken().getBytes(StandardCharsets.UTF_8);
        byte[] actual = presented.getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(expected, actual);
    }

    private ProcessedFillResponse toResponse(ProcessedFillEntity entity) {
        return new ProcessedFillResponse(
                entity.getSourceFillId(),
                entity.getTakerOrderId(),
                entity.getMakerOrderId(),
                entity.getSymbol(),
                entity.getFillPrice(),
                entity.getFillQuantity(),
                entity.getTakerSide(),
                entity.getIngestedAt().toString());
    }

    private static RiskStatusResponse toRiskStatus(SymbolRiskStatusEntity status) {
        return new RiskStatusResponse(
                status.getSymbol(),
                status.getStatus(),
                status.getReason(),
                status.getTrippedAt() == null ? null : status.getTrippedAt().toString(),
                status.getResetAt() == null ? null : status.getResetAt().toString());
    }

    private record ErrorBody(String error) {
    }
}
