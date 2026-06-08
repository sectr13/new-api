package setting

import (
	"fmt"
	"os"
	"strconv"
)

var (
	MntPayEnabled bool
	MntAppId      string
	MntMerchantId string
	MntSecretKey  string // never logged
	MntGatewayUrl string
	MntNotifyUrl  string
	MntReturnUrl  string
	MntUsdRate    float64 = 3400.0
)

// InitMntFromEnv loads MNT payment configuration from environment variables.
// Must be called before routing is set up. Logs enabled status but never logs key material.
func InitMntFromEnv() {
	MntPayEnabled = os.Getenv("MNT_PAY_ENABLED") == "true"
	MntAppId = os.Getenv("MNT_PAY_APP_ID")
	MntMerchantId = os.Getenv("MNT_PAY_MERCHANT_ID")
	MntSecretKey = os.Getenv("MNT_PAY_SECRET_KEY")
	MntGatewayUrl = os.Getenv("MNT_PAY_GATEWAY_URL")
	MntNotifyUrl = os.Getenv("MNT_PAY_NOTIFY_URL")
	MntReturnUrl = os.Getenv("MNT_PAY_RETURN_URL")

	if rateStr := os.Getenv("MNT_USD_RATE"); rateStr != "" {
		if rate, err := strconv.ParseFloat(rateStr, 64); err == nil && rate > 0 {
			MntUsdRate = rate
		}
	}

	// Production safety: if enabled without a secret key in non-debug mode, auto-disable.
	// GIN_MODE defaults to "release"; only "debug" is development.
	if MntPayEnabled && MntSecretKey == "" && os.Getenv("GIN_MODE") != "debug" {
		fmt.Println("[MNT] WARNING: MNT_PAY_SECRET_KEY is not set in production mode. MNT payment auto-disabled for safety. Set GIN_MODE=debug to run without a key in development.")
		MntPayEnabled = false
	}

	fmt.Printf("[MNT] payment enabled: %v, USD rate: %.0f\n", MntPayEnabled, MntUsdRate)
}
