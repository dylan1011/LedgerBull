package com.ledgerbull.auth.service;

/** An auth failure with the HTTP status to return. Messages never say which part was wrong. */
public class AuthException extends RuntimeException {

    private final int status;

    public AuthException(int status, String message) {
        super(message);
        this.status = status;
    }

    public int status() {
        return status;
    }
}
