document.addEventListener('DOMContentLoaded', function () {
    const form = document.getElementById('resetPasswordForm');
    const resetBtn = document.getElementById('resetBtn');
    const resetCard = document.getElementById('resetCard');
    const invalidCard = document.getElementById('invalidCard');
    const successCard = document.getElementById('successCard');
    const errorMessage = document.getElementById('errorMessage');
    const passwordInput = document.getElementById('password');
    const confirmPasswordInput = document.getElementById('confirmPassword');
    const passwordMeter = document.getElementById('passwordMeter');
    const passwordRules = document.getElementById('passwordRules');
    const matchStatus = document.getElementById('matchStatus');
    const token = new URLSearchParams(window.location.search).get('token')?.trim();

    if (!token) {
        resetCard.hidden = true;
        invalidCard.hidden = false;
        return;
    }

    bindPasswordToggle(document.getElementById('togglePassword'), passwordInput, 'password');
    bindPasswordToggle(document.getElementById('toggleConfirmPassword'), confirmPasswordInput, 'password confirmation');

    passwordInput.addEventListener('input', () => {
        updateStrength();
        updateMatch();
        clearErrorState(passwordInput);
    });

    confirmPasswordInput.addEventListener('input', () => {
        updateMatch();
        clearErrorState(confirmPasswordInput);
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const password = passwordInput.value;
        const confirmPassword = confirmPasswordInput.value;

        hideError();
        passwordInput.removeAttribute('aria-invalid');
        confirmPasswordInput.removeAttribute('aria-invalid');

        if (password.length < 12) {
            passwordInput.setAttribute('aria-invalid', 'true');
            showError('Your new password must contain at least 12 characters.');
            passwordInput.focus();
            return;
        }

        if (password.length > 128) {
            passwordInput.setAttribute('aria-invalid', 'true');
            showError('Your new password cannot exceed 128 characters.');
            passwordInput.focus();
            return;
        }

        if (password !== confirmPassword) {
            confirmPasswordInput.setAttribute('aria-invalid', 'true');
            showError('The passwords do not match. Enter the same password in both fields.');
            confirmPasswordInput.focus();
            return;
        }

        setLoading(true);
        try {
            await window.APIService.resetPassword(token, password);
            form.reset();
            history.replaceState(null, '', window.location.pathname);
            resetCard.hidden = true;
            successCard.hidden = false;
        } catch (error) {
            const message = String(error?.message || 'We could not reset your password. Please request a new link.');
            if (/invalid|expired|token|link/i.test(message)) {
                resetCard.hidden = true;
                invalidCard.hidden = false;
            } else {
                showError(message);
            }
        } finally {
            setLoading(false);
        }
    });

    function bindPasswordToggle(button, input, label) {
        button.addEventListener('click', () => {
            const visible = input.type === 'password';
            input.type = visible ? 'text' : 'password';
            button.setAttribute('aria-pressed', String(visible));
            button.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} ${label}`);
            const icon = button.querySelector('i');
            icon.classList.toggle('fa-eye', !visible);
            icon.classList.toggle('fa-eye-slash', visible);
        });
    }

    function updateStrength() {
        const value = passwordInput.value;
        let score = 0;
        if (value.length >= 12) score += 1;
        if (value.length >= 12) score += 1;
        if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
        if (/\d/.test(value) && /[^A-Za-z0-9]/.test(value)) score += 1;
        passwordMeter.dataset.score = value ? String(Math.max(1, score)) : '0';

        const labels = ['At least 12 characters', 'Password strength: weak', 'Password strength: fair', 'Password strength: good', 'Password strength: strong'];
        passwordRules.textContent = labels[value ? Math.max(1, score) : 0];
        passwordRules.dataset.tone = value && value.length < 12 ? 'danger' : (score >= 3 ? 'success' : '');
    }

    function updateMatch() {
        if (!confirmPasswordInput.value) {
            matchStatus.textContent = 'Both passwords must match.';
            matchStatus.dataset.tone = '';
            return;
        }
        const matches = passwordInput.value === confirmPasswordInput.value;
        matchStatus.textContent = matches ? 'Passwords match.' : 'Passwords do not match yet.';
        matchStatus.dataset.tone = matches ? 'success' : 'danger';
    }

    function clearErrorState(input) {
        input.removeAttribute('aria-invalid');
        hideError();
    }

    function setLoading(loading) {
        resetBtn.disabled = loading;
        resetBtn.classList.toggle('is-loading', loading);
        resetBtn.setAttribute('aria-busy', String(loading));
    }

    function showError(message) {
        document.getElementById('errorText').textContent = message;
        errorMessage.hidden = false;
    }

    function hideError() {
        errorMessage.hidden = true;
    }
});
