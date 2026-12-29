package com.ledgerbull.auth.service;

import com.ledgerbull.auth.config.AuthProperties;
import com.ledgerbull.auth.entity.UserEntity;
import com.ledgerbull.auth.repository.UserRepository;
import com.ledgerbull.auth.web.dto.TokenResponse;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;

@Service
public class AuthService {

    private static final Logger log = LoggerFactory.getLogger(AuthService.class);
    private static final Pattern USERNAME = Pattern.compile("^[a-z0-9_.-]{3,32}$");
    static final int MIN_PASSWORD = 12;
    static final int MAX_PASSWORD = 128;
    private static final String BAD_LOGIN = "invalid username or password";

    private final UserRepository users;
    private final JwtIssuer jwtIssuer;
    private final AuthProperties props;
    private final PasswordEncoder encoder = new BCryptPasswordEncoder(12);
    /** Compared against when the user does not exist, so a miss takes as long as a wrong password. */
    private final String dummyHash = encoder.encode("not-a-real-password-for-timing");

    public AuthService(UserRepository users, JwtIssuer jwtIssuer, AuthProperties props) {
        this.users = users;
        this.jwtIssuer = jwtIssuer;
        this.props = props;
    }

    /** Self sign-up. Always creates a TRADER; ADMIN only comes from the bootstrap env vars. */
    public TokenResponse register(String rawUsername, String password) {
        if (!props.allowRegistration()) {
            throw new AuthException(403, "registration is disabled");
        }
        String username = normalize(rawUsername);
        validate(username, password);
        if (users.existsByUsername(username)) {
            throw new AuthException(409, "username already taken");
        }
        UserEntity user = new UserEntity();
        user.setUsername(username);
        user.setPasswordHash(encoder.encode(password));
        user.setRole(UserEntity.ROLE_TRADER);
        try {
            users.save(user);
        } catch (DataIntegrityViolationException ex) {
            throw new AuthException(409, "username already taken");
        }
        log.info("registered user {} role {}", username, UserEntity.ROLE_TRADER);
        return token(user);
    }

    public TokenResponse login(String rawUsername, String password) {
        String username = normalize(rawUsername);
        Optional<UserEntity> user = username == null ? Optional.empty() : users.findByUsername(username);
        String hash = user.map(UserEntity::getPasswordHash).orElse(dummyHash);
        boolean ok = password != null && encoder.matches(password, hash);
        if (user.isEmpty() || !ok) {
            log.info("failed login for {}", username);
            throw new AuthException(401, BAD_LOGIN);
        }
        return token(user.get());
    }

    /** Creates or resets the admin from LEDGERBULL_ADMIN_USERNAME / LEDGERBULL_ADMIN_PASSWORD. */
    public void bootstrapAdmin() {
        String username = normalize(props.adminUsername());
        String password = props.adminPassword();
        if (username == null || password == null || password.isBlank()) {
            log.warn("LEDGERBULL_ADMIN_PASSWORD is empty: no admin user created");
            return;
        }
        validate(username, password);
        UserEntity admin = users.findByUsername(username).orElseGet(UserEntity::new);
        boolean created = admin.getId() == null;
        admin.setUsername(username);
        admin.setRole(UserEntity.ROLE_ADMIN);
        if (created || admin.getPasswordHash() == null || !encoder.matches(password, admin.getPasswordHash())) {
            admin.setPasswordHash(encoder.encode(password));
        }
        users.save(admin);
        log.info("{} admin user {}", created ? "created" : "checked", username);
    }

    private TokenResponse token(UserEntity user) {
        return new TokenResponse(
                jwtIssuer.issue(user.getUsername(), user.getRole()),
                "Bearer",
                jwtIssuer.ttlSeconds(),
                user.getUsername(),
                user.getRole());
    }

    private static String normalize(String raw) {
        return raw == null ? null : raw.trim().toLowerCase(Locale.ROOT);
    }

    private static void validate(String username, String password) {
        if (username == null || !USERNAME.matcher(username).matches()) {
            throw new AuthException(400, "username must be 3-32 chars: a-z 0-9 _ . -");
        }
        if (password == null || password.length() < MIN_PASSWORD || password.length() > MAX_PASSWORD) {
            throw new AuthException(400, "password must be " + MIN_PASSWORD + "-" + MAX_PASSWORD + " characters");
        }
    }
}
