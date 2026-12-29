package com.ledgerbull.auth;

import com.ledgerbull.auth.repository.UserRepository;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

@SpringBootTest
class AuthServiceApplicationTests {

    @MockitoBean
    UserRepository userRepository;

    @Test
    void contextLoads() {
    }
}
