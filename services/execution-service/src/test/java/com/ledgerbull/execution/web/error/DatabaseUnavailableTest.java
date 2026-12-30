package com.ledgerbull.execution.web.error;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.CannotCreateTransactionException;

class DatabaseUnavailableTest {

    private final ExecutionExceptionHandler handler = new ExecutionExceptionHandler();

    @Test
    void databaseOutageIsA503WithRetryAfter() {
        var response = handler.handleDatabaseUnavailable(new DataAccessResourceFailureException("connection refused"));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(response.getHeaders().getFirst("Retry-After")).isEqualTo("5");
        assertThat(response.getBody().error()).isEqualTo("database unavailable");
    }

    @Test
    void noConnectionAtTransactionStartIsAlsoA503() {
        var response = handler.handleDatabaseUnavailable(new CannotCreateTransactionException("no connection"));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
    }

    @Test
    void duplicateKeyIsAConflictNotAnOutage() {
        var response = handler.handleConflict(new DataIntegrityViolationException("duplicate key"));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
    }
}
