package com.ledgerbull.position.web.error;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.CannotCreateTransactionException;

class DatabaseUnavailableHandlerTest {

    private final DatabaseUnavailableHandler handler = new DatabaseUnavailableHandler();

    @Test
    void databaseOutageIsA503WithRetryAfter() {
        var response = handler.handleDatabaseUnavailable(new DataAccessResourceFailureException("connection refused"));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(response.getHeaders().getFirst("Retry-After")).isEqualTo("5");
        assertThat(response.getBody()).containsEntry("error", "database unavailable");
    }

    @Test
    void noConnectionAtTransactionStartIsAlsoA503() {
        var response = handler.handleDatabaseUnavailable(new CannotCreateTransactionException("no connection"));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        // never leak SQL or host names to the caller
        assertThat(response.getBody().get("error")).doesNotContain("no connection");
    }

    @Test
    void duplicateKeyIsAConflictNotAnOutage() {
        var response = handler.handleConflict(new DataIntegrityViolationException("duplicate key"));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
    }
}
