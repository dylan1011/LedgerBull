package com.ledgerbull.auth.web.dto;

public record CredentialsRequest(String username, String password) {

    /** Never print the password. */
    @Override
    public String toString() {
        return "CredentialsRequest[username=" + username + ", password=***]";
    }
}
