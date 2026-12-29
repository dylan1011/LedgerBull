package com.ledgerbull.auth.service;

import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

@Component
public class AdminBootstrap {

    private final AuthService authService;

    public AdminBootstrap(AuthService authService) {
        this.authService = authService;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void onReady() {
        authService.bootstrapAdmin();
    }
}
