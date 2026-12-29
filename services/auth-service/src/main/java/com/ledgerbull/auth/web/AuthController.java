package com.ledgerbull.auth.web;

import com.ledgerbull.auth.service.AuthException;
import com.ledgerbull.auth.service.AuthService;
import com.ledgerbull.auth.web.dto.CredentialsRequest;
import com.ledgerbull.auth.web.dto.TokenResponse;
import com.ledgerbull.auth.web.dto.UserResponse;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final AuthService authService;

    public AuthController(AuthService authService) {
        this.authService = authService;
    }

    @PostMapping("/register")
    public TokenResponse register(@RequestBody CredentialsRequest request) {
        return authService.register(request.username(), request.password());
    }

    @PostMapping("/login")
    public TokenResponse login(@RequestBody CredentialsRequest request) {
        return authService.login(request.username(), request.password());
    }

    /** Who the gateway says is calling (it sets these headers after checking the JWT). */
    @GetMapping("/me")
    public UserResponse me(
            @RequestHeader(name = "X-Auth-User", required = false) String user,
            @RequestHeader(name = "X-Auth-Roles", required = false) String roles) {
        if (user == null || user.isBlank()) {
            throw new AuthException(401, "not signed in");
        }
        return new UserResponse(user, roles == null ? "" : roles);
    }

    @ExceptionHandler(AuthException.class)
    public ResponseEntity<Map<String, String>> handle(AuthException ex) {
        return ResponseEntity.status(ex.status()).body(Map.of("error", ex.getMessage()));
    }
}
