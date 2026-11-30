document.addEventListener('DOMContentLoaded', function () {
    const form = document.getElementById('forgotPasswordForm');
    const resetBtn = document.getElementById('resetBtn');
    const errorMessage = document.getElementById('errorMessage');
    const emailInput = document.getElementById('email');
    const requestCard = document.getElementById('requestCard');
    const successCard = document.getElementById('successCard');
    const tryAgainBtn = document.getElementById('tryAgainBtn');

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = emailInput.value.trim().toLowerCase();

        if (!email || !emailInput.validity.valid) {
            showError('Enter a valid email address to continue.');
            emailInput.setAttribute('aria-invalid', 'true');
            emailInput.focus();
            return;
        }

        showLoading(true);
        hideError();

        try {
            await window.APIService.forgotPassword(email);
            document.getElementById('submittedEmail').textContent = email;
            form.reset();
            requestCard.hidden = true;
            successCard.hidden = false;
            successCard.focus?.();
        } catch (error) {
            showError(error.message || 'We could not send the reset link. Please try again.');
        } finally {
            showLoading(false);
        }
    });

    emailInput.addEventListener('input', () => {
        emailInput.removeAttribute('aria-invalid');
        hideError();
    });

    tryAgainBtn.addEventListener('click', () => {
        successCard.hidden = true;
        requestCard.hidden = false;
        emailInput.focus();
    });

    function showLoading(show) {
        resetBtn.disabled = show;
        resetBtn.classList.toggle('is-loading', show);
        resetBtn.setAttribute('aria-busy', String(show));
    }

    function showError(message) {
        document.getElementById('errorText').textContent = message;
        errorMessage.hidden = false;
    }

    function hideError() {
        errorMessage.hidden = true;
    }
});
