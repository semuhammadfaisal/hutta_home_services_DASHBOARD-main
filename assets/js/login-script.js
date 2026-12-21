class LoginManager {
    constructor(form) {
        this.form = form;
        this.button = form.querySelector('#loginBtn');
        this.error = form.querySelector('#errorMessage');
        const params = new URLSearchParams(window.location.search);
        // Old marketing links can preselect a public signup type, never the login role.
        const portal = params.get('portal');
        if (['residential', 'commercial', 'real_estate_agent', 'vendor'].includes(portal)) {
            document.getElementById('createAccountLink').href = '/pages/signup.html?portal=' + portal;
        }
        this.returnTo = params.get('returnTo') || '';
        form.addEventListener('submit', event => this.handleLogin(event));
        form.addEventListener('input', () => { this.error.style.display = 'none'; });
        const toggle = form.querySelector('#togglePassword');
        toggle.addEventListener('click', () => {
            const input = form.elements.password;
            const show = input.type === 'password';
            input.type = show ? 'text' : 'password';
            toggle.setAttribute('aria-pressed', String(show));
            toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
            toggle.querySelector('i')?.classList.toggle('fa-eye', !show);
            toggle.querySelector('i')?.classList.toggle('fa-eye-slash', show);
        });
    }

    async handleLogin(event) {
        event.preventDefault();
        if (this.button.disabled) return;
        const fields = this.form.elements;
        const email = fields.email.value.trim();
        const password = fields.password.value;
        if (!email || !fields.email.validity.valid || !password) {
            const badEmail = !email || !fields.email.validity.valid;
            this.showError(badEmail ? 'Enter a valid email address.' : 'Enter your password.');
            (badEmail ? fields.email : fields.password).focus();
            return;
        }

        this.error.style.display = 'none';
        this.button.disabled = true;
        this.button.classList.add('is-loading');
        this.button.setAttribute('aria-label', 'Signing in');
        try {
            const response = await window.APIService.login(email, password, this.returnTo, fields.rememberMe.checked);
            const destination = response.destination;
            if (typeof destination !== 'string' || !destination.startsWith('/') ||
                destination.startsWith('//') || new URL(destination, location.origin).origin !== location.origin) {
                throw new Error('Could not open your workspace. Please try again.');
            }
            const invitation = ['real_estate_agent', 'residential'].includes(response.user?.role)
                && /^#invitation=[A-Za-z0-9_-]{32,100}$/.test(location.hash) ? location.hash : '';
            this.button.classList.remove('is-loading');
            this.button.setAttribute('aria-label', 'Signed in');
            this.button.innerHTML = '<span class="submit-btn__success-icon" aria-hidden="true">&#10003;</span><span>Signed in</span>';
            window.location.replace(destination + invitation);
        } catch (error) {
            this.button.disabled = false;
            this.button.classList.remove('is-loading');
            this.button.removeAttribute('aria-label');
            this.showError(error.status === 401 || error.message === 'Invalid credentials'
                ? 'Check your email and password, or use Forgot password.'
                : error.message || 'Sign in failed. Please try again.');
        }
    }

    showError(message) {
        this.error.querySelector('#errorText').textContent = message;
        this.error.style.display = 'flex';
    }
}

// Session Management for Dashboard
class SessionManager {
    static checkAuthentication() {
        return window.AuthSession?.user ? { user: window.AuthSession.user, isAuthenticated: true } : null;
    }

    static async logout() {
        try {
            await window.APIService?.logout();
        } finally {
            window.location.replace('/pages/login.html');
        }
    }

    static getUserInfo() {
        return this.checkAuthentication();
    }
}

// Initialize login manager when DOM is loaded
document.addEventListener('DOMContentLoaded', function() {
    const form = document.getElementById('loginForm');
    if (!form) return;
    const manager = new LoginManager(form);
    if (!window.APIService) {
        manager.button.disabled = true;
        manager.showError('Sign in could not load. Refresh this page to try again.');
    }
    window.AppLogger?.debug('Login system initialized');
});

// Export for use in other files
window.SessionManager = SessionManager;
