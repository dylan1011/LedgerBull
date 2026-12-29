package com.ledgerbull.execution.web.error;

/**
 * The engine did not answer before the deadline. Unlike "unreachable", the order MAY have
 * reached the engine, so its outcome is unknown (the order is marked UNKNOWN, not REJECTED).
 */
public class EngineTimeoutException extends EngineUnavailableException {

    public EngineTimeoutException(String message, Throwable cause) {
        super(message, cause);
    }
}
