package com.ledgerbull.execution.web.dto;

import java.util.List;

/** A page of fills. Pass {@code next_after_id} back as {@code after_id} while {@code has_more}. */
public record FillPageResponse(List<FillRecordResponse> fills, long next_after_id, boolean has_more) {
}
