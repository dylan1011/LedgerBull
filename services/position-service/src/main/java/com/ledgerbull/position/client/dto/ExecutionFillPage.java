package com.ledgerbull.position.client.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;

@JsonIgnoreProperties(ignoreUnknown = true)
public record ExecutionFillPage(List<ExecutionIngestFill> fills, long next_after_id, boolean has_more) {
}
