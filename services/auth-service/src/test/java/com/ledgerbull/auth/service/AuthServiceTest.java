package com.ledgerbull.auth.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.ledgerbull.auth.config.AuthProperties;
import com.ledgerbull.auth.entity.UserEntity;
import com.ledgerbull.auth.repository.UserRepository;
import com.ledgerbull.auth.web.dto.TokenResponse;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class AuthServiceTest {

    static final String SECRET = "test-secret-that-is-at-least-32-bytes-long";

    @Mock
    private UserRepository users;

    private AuthService service;

    static AuthProperties props(String adminPassword, boolean allowRegistration) {
        return new AuthProperties(SECRET, "ledgerbull-auth", 60, "admin", adminPassword, allowRegistration);
    }

    @BeforeEach
    void setUp() {
        AuthProperties p = props("", true);
        service = new AuthService(users, new JwtIssuer(p), p);
        when(users.save(any(UserEntity.class))).thenAnswer(inv -> inv.getArgument(0));
    }

    @Test
    void registerHashesPasswordAndIsAlwaysTrader() {
        TokenResponse token = service.register("  Alice  ", "correct horse battery");

        ArgumentCaptor<UserEntity> saved = ArgumentCaptor.forClass(UserEntity.class);
        verify(users).save(saved.capture());
        assertEquals("alice", saved.getValue().getUsername());
        assertEquals("TRADER", saved.getValue().getRole());
        assertTrue(saved.getValue().getPasswordHash().startsWith("$2"));
        assertNotEquals("correct horse battery", saved.getValue().getPasswordHash());
        assertEquals("TRADER", token.role());
        assertEquals("Bearer", token.token_type());
    }

    @Test
    void registerRejectsBadInput() {
        assertEquals(400, assertThrows(AuthException.class, () -> service.register("a", "correct horse battery")).status());
        assertEquals(400, assertThrows(AuthException.class, () -> service.register("bob", "short")).status());
        assertEquals(400, assertThrows(AuthException.class, () -> service.register("bad name!", "correct horse battery")).status());
    }

    @Test
    void registerDuplicateIs409() {
        when(users.existsByUsername("alice")).thenReturn(true);
        assertEquals(409, assertThrows(AuthException.class, () -> service.register("alice", "correct horse battery")).status());
    }

    @Test
    void registrationCanBeTurnedOff() {
        AuthProperties p = props("", false);
        AuthService closed = new AuthService(users, new JwtIssuer(p), p);
        assertEquals(403, assertThrows(AuthException.class, () -> closed.register("alice", "correct horse battery")).status());
    }

    @Test
    void loginChecksPassword() {
        service.register("alice", "correct horse battery");
        ArgumentCaptor<UserEntity> saved = ArgumentCaptor.forClass(UserEntity.class);
        verify(users).save(saved.capture());
        when(users.findByUsername("alice")).thenReturn(Optional.of(saved.getValue()));

        assertEquals("alice", service.login("ALICE", "correct horse battery").username());
        AuthException wrong = assertThrows(AuthException.class, () -> service.login("alice", "wrong password!!"));
        assertEquals(401, wrong.status());
        AuthException missing = assertThrows(AuthException.class, () -> service.login("nobody", "whatever password"));
        assertEquals(wrong.getMessage(), missing.getMessage()); // same message: no user enumeration
    }

    @Test
    void bootstrapAdminCreatesAdminOnlyWhenPasswordSet() {
        service.bootstrapAdmin();
        verify(users, never()).save(any());

        AuthProperties p = props("admin-password-123", true);
        AuthService withAdmin = new AuthService(users, new JwtIssuer(p), p);
        when(users.findByUsername("admin")).thenReturn(Optional.empty());
        withAdmin.bootstrapAdmin();
        ArgumentCaptor<UserEntity> saved = ArgumentCaptor.forClass(UserEntity.class);
        verify(users).save(saved.capture());
        assertEquals("ADMIN", saved.getValue().getRole());
    }

    @Test
    void shortSecretFailsFast() {
        assertThrows(IllegalStateException.class,
                () -> new AuthProperties("too-short", "ledgerbull-auth", 60, "admin", "", true));
    }
}
