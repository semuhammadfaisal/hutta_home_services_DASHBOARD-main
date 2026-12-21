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
                ? 'Open your home workspace. Existing property records are linked separately.'
                : portal === 'commercial'
                    ? 'Organization and location access are managed separately.'
                    : 'Open your agent workspace and set up your profile.';
        document.querySelector('#signupBtn .submit-btn__text').textContent = portal === 'vendor' ? 'Create vendor account' : 'Create account';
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

        const password = form.elements.password.value;
        if (password !== form.elements.confirmPassword.value) {
            this.showError('Passwords do not match.');
            form.elements.confirmPassword.focus();
            return;
        }
        this.showLoading(true);
        this.hideError();
        
        try {
            let session;
            if (requestedPortal === 'vendor') {
                const data = new FormData(form);
                session = await window.APIService.signupVendor({
                    password,
                    companyName: data.get('companyName'), legalBusinessName: data.get('legalBusinessName'),
                    contactName: fullName, phone: data.get('phone'), email,
                    entityType: data.get('entityType'), businessAddress: data.get('businessAddress'),
                    tradeClassifications: String(data.get('trades') || '').split(',').map(value => value.trim()).filter(Boolean),
                    licensedTrade: document.getElementById('vendorLicensedTrade').checked,
                    rocLicenseNumber: data.get('rocLicenseNumber'), rocClassification: data.get('rocClassification'),
                    serviceArea: { basePostalCode: data.get('basePostalCode'), radiusMiles: Number(data.get('radiusMiles')) }
                });
            } else {
                session = await window.APIService.signup({ name: fullName, email, password, requestedRole, requestedPortal });
            }
            if (!session?.destination) throw new Error('Could not open your portal. Please sign in.');
            window.location.replace(session.destination);
        } catch (error) {
            this.showError(error.message || 'Signup failed. Please try again.');
            this.showLoading(false);
        }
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
    window.renderSignupIcons?.();
    window.AppLogger?.debug('Signup system initialized');
});
