package com.ledgerbull.position.client;

import com.ledgerbull.position.client.dto.ExecutionFillPage;
import com.ledgerbull.position.client.dto.ExecutionIngestFill;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

@Component
public class ExecutionClient {

    private static final Logger log = LoggerFactory.getLogger(ExecutionClient.class);
    static final int PAGE_SIZE = 500;
    /** Bound one poll: at most this many pages (100k trade records); the next poll continues. */
    static final int MAX_PAGES_PER_POLL = 200;

    private final RestClient executionRestClient;

    public ExecutionClient(RestClient executionRestClient) {
        this.executionRestClient = executionRestClient;
    }

    /**
     * Reads trade records with execution fill id greater than {@code afterId} through the bulk
     * endpoint, one HTTP call per page of {@value #PAGE_SIZE} (no per-order calls). Sorted by
     * created_at, then id, so FIFO replay follows trade time. Marks execution unreachable on
     * connection errors.
     */
    public ExecutionFillsFetchResult fetchFillsAfter(long afterId) {
        try {
            List<ExecutionIngestFill> fills = new ArrayList<>();
            long cursor = afterId;
            for (int page = 0; page < MAX_PAGES_PER_POLL; page++) {
                final long after = cursor;
                ExecutionFillPage response = executionRestClient.get()
                        .uri(uriBuilder -> uriBuilder
                                .path("/api/execution/fills")
                                .queryParam("after_id", after)
                                .queryParam("limit", PAGE_SIZE)
                                .build())
                        .retrieve()
                        .body(ExecutionFillPage.class);
                if (response == null || response.fills() == null) {
                    break;
                }
                fills.addAll(response.fills());
                if (!response.has_more() || response.next_after_id() <= cursor) {
                    break;
                }
                cursor = response.next_after_id();
            }
            fills.sort(Comparator
                    .comparing(ExecutionIngestFill::created_at, Comparator.nullsLast(String::compareTo))
                    .thenComparingLong(ExecutionIngestFill::id));
            return ExecutionFillsFetchResult.success(fills);
        } catch (RestClientException ex) {
            log.warn("Execution service unreachable while fetching fills: {}", ex.getMessage());
            return ExecutionFillsFetchResult.unreachable();
        }
    }

    /** Full read from the start. Kept for callers that want everything. */
    public ExecutionFillsFetchResult fetchAllFills() {
        return fetchFillsAfter(0L);
    }
}
