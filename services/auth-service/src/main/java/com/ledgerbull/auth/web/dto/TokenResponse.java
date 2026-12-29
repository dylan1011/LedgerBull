package com.ledgerbull.auth.web.dto;

public record TokenResponse(String access_token, String token_type, long expires_in, String username, String role) {
}
