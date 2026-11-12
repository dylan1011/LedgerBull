package com.ledgerbull.position.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;

@Entity
@Table(name = "symbol_risk_status")
public class SymbolRiskStatusEntity {

    public static final String STATUS_ACTIVE = "ACTIVE";
    public static final String STATUS_KILLED = "KILLED";

    @Id
    @Column(nullable = false, length = 32)
    private String symbol;

    @Column(nullable = false, length = 16)
    private String status;

    @Column(length = 512)
    private String reason;

    @Column(name = "tripped_at")
    private OffsetDateTime trippedAt;

    @Column(name = "reset_at")
    private OffsetDateTime resetAt;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;

    @PrePersist
    void onCreate() {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        if (updatedAt == null) {
            updatedAt = now;
        }
        if (status == null || status.isBlank()) {
            status = STATUS_ACTIVE;
        }
    }

    @PreUpdate
    void onUpdate() {
        updatedAt = OffsetDateTime.now(ZoneOffset.UTC);
    }

    public String getSymbol() {
        return symbol;
    }

    public void setSymbol(String symbol) {
        this.symbol = symbol;
    }

    public String getStatus() {
        return status;
    }

    public void setStatus(String status) {
        this.status = status;
    }

    public String getReason() {
        return reason;
    }

    public void setReason(String reason) {
        this.reason = reason;
    }

    public OffsetDateTime getTrippedAt() {
        return trippedAt;
    }

    public void setTrippedAt(OffsetDateTime trippedAt) {
        this.trippedAt = trippedAt;
    }

    public OffsetDateTime getResetAt() {
        return resetAt;
    }

    public void setResetAt(OffsetDateTime resetAt) {
        this.resetAt = resetAt;
    }

    public OffsetDateTime getUpdatedAt() {
        return updatedAt;
    }

    public void setUpdatedAt(OffsetDateTime updatedAt) {
        this.updatedAt = updatedAt;
    }

    public boolean isKilled() {
        return STATUS_KILLED.equalsIgnoreCase(status);
    }
}
