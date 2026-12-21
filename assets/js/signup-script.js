// Signup System Manager
class SignupManager {
    constructor() {
        this.portalNames = { residential: 'Residential Client Portal', real_estate_agent: 'Real Estate Agent Portal', commercial: 'Commercial Client Portal', vendor: 'Vendor Portal' };
        this.initializeEventListeners();
        const portal = new URLSearchParams(window.location.search).get('portal');
        if (Object.hasOwn(this.portalNames, portal)) {
            document.getElementById('signupPortal').value = portal;
        } else if (portal) {
            const url = new URL(window.location.href);
            url.searchParams.set('portal', 'residential');
            window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
        }
        this.updatePortal();
    }

    updatePortal() {
        const portal = document.getElementById('signupPortal').value;
        const vendorFields = document.getElementById('vendorSignupFields');
        vendorFields.hidden = portal !== 'vendor';
        vendorFields.disabled = portal !== 'vendor';
        document.getElementById('signupPortalHelp').textContent = portal === 'vendor'
            ? 'Enter your company details below. Your full name is the company contact name. Compliance is completed securely after registration.'
            : portal === 'residential'
                ? 'Verify your email and set a password to open your portal immediately. Use the email on your customer profile if you have one.'
                : portal === 'commercial'
                    ? 'Verify your email to open your workspace. Organization and location access are managed separately.'
                    : 'Verify your email to open your agent workspace and set up your profile.';
        document.querySelector('#signupBtn .submit-btn__text').textContent = portal === 'vendor' ? 'Create vendor account' : 'Request account';
        this.updateRocRequirement();
    }

    updateRocRequirement() {
        const required = document.getElementById('signupPortal').value === 'vendor' && document.getElementById('vendorLicensedTrade').checked;
        document.getElementById('vendorRocNumber').required = required;
        document.getElementById('vendorRocRequired').hidden = !required;
    }

    initializeEventListeners() {
        const signupForm = document.getElementById('signupForm');
        signupForm.addEventListener('submit', (e) => this.handleSignup(e));
        document.getElementById('signupPortal').addEventListener('change', () => this.updatePortal());
        document.getElementById('vendorLicensedTrade').addEventListener('change', () => this.updateRocRequirement());

    }

    async handleSignup(e) {
        e.preventDefault();
        const form = e.currentTarget;
        if (form.getAttribute('aria-busy') === 'true' || !form.reportValidity()) return;
        const requestedPortal = document.getElementById('signupPortal').value;
        
        const fullName = document.getElementById('fullName').value.trim();
        const email = document.getElementById('email').value.trim().toLowerCase();
        const requestedRole = requestedPortal;
        const agreeTerms = document.getElementById('agreeTerms').checked;
        
        // Validation
        if (fullName.length < 2 || !email || !Object.hasOwn(this.portalNames, requestedRole)) {
            this.showError('Enter your full name, email address and portal.');
            return;
        }

        if (!agreeTerms) {
            this.showError('Please agree to the Terms & Conditions');
            return;
        }

        this.showLoading(true);
        this.hideError();
        
        try {
            if (requestedPortal === 'vendor') {
                const data = new FormData(form);
                await window.APIService.signupVendor({
                    companyName: data.get('companyName'), legalBusinessName: data.get('legalBusinessName'),
                    contactName: fullName, phone: data.get('phone'), email,
                    entityType: data.get('entityType'), businessAddress: data.get('businessAddress'),
                    tradeClassifications: String(data.get('trades') || '').split(',').map(value => value.trim()).filter(Boolean),
                    licensedTrade: document.getElementById('vendorLicensedTrade').checked,
                    rocLicenseNumber: data.get('rocLicenseNumber'), rocClassification: data.get('rocClassification'),
                    serviceArea: { basePostalCode: data.get('basePostalCode'), radiusMiles: Number(data.get('radiusMiles')) }
                });
                this.showRoleConfirmation(requestedRole);
                return;
            }
            await window.APIService.signup({
                name: fullName,
                email: email,
                requestedRole: requestedRole,
                requestedPortal
            });
            
            // Show success message and redirect to confirmation page
            this.showRoleConfirmation(requestedRole);
        } catch (error) {
            this.showError(error.message || 'Signup failed. Please try again.');
            this.showLoading(false);
        }
    }

    showRoleConfirmation(requestedRole) {
        const roleNames = this.portalNames;
        
        const formCard = document.querySelector('.form-card');
        formCard.innerHTML = `
            <div class="signup-success">
                <div class="signup-success__icon"><i class="fas fa-check" aria-hidden="true"></i></div>
                <h1 id="signupTitle" tabindex="-1" class="card-title">Check your email</h1>
                <p class="card-subtitle">If eligible, you’ll receive a link to activate your account or reset your existing password.</p>

                <div class="signup-success__panel">
                    <h2><i class="fas fa-circle-info"></i> What happens next?</h2>
                    <p>You requested: <strong>${roleNames[requestedRole]}</strong></p>
                    <p>Open the link to verify your email and create a secure password.</p>
                    <p>Your portal opens immediately after activation. ${requestedRole === 'vendor' ? 'Complete your company compliance details to qualify for work.' : requestedRole === 'commercial' ? 'Connect your organization to access its locations.' : requestedRole === 'real_estate_agent' ? 'Complete your agent profile to get started.' : 'If no properties are connected, you can add your first home.'}</p>
                </div>

                <div class="signup-success__notice">
                    <i class="fas fa-triangle-exclamation" aria-hidden="true"></i>
                    Use the latest email. Activation links expire after 24 hours and password reset links after one hour.
                </div>

                <a href="login.html?portal=${requestedRole}" class="submit-btn">
                    <i class="fas fa-arrow-left" aria-hidden="true"></i>
                    Go to sign in
                </a>
            </div>
        `;
        window.renderSignupIcons?.();
        document.getElementById('signupTitle').focus();
    }

    showLoading(show) {
        const signupBtn = document.getElementById('signupBtn');
        const signupForm = document.getElementById('signupForm');
        if (!signupBtn || !signupForm) return;
        signupBtn.disabled = show;
        signupBtn.classList.toggle('is-loading', show);
        signupForm.setAttribute('aria-busy', String(show));
    }

    showError(message) {
        const errorDiv = document.getElementById('errorMessage');
        const errorText = document.getElementById('errorText');
        
        errorText.textContent = message;
        errorDiv.style.display = 'flex';
        
    }

    hideError() {
        const errorDiv = document.getElementById('errorMessage');
        errorDiv.style.display = 'none';
    }

}

document.addEventListener('DOMContentLoaded', function() {
    if (typeof window.APIService === 'undefined') {
        document.getElementById('signupForm').addEventListener('submit', event => event.preventDefault());
        document.getElementById('errorText').textContent = 'Signup could not load. Refresh the page and try again.';
        document.getElementById('errorMessage').style.display = 'flex';
        return;
    }
    
    new SignupManager();
    window.AppLogger?.debug('Signup system initialized');
});
