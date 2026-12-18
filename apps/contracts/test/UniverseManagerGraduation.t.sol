// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/interfaces/IERC20.sol";
import {UniverseManager} from "../src/UniverseManager.sol";
import {UniverseFactory} from "../src/factories/UniverseFactory.sol";
import {IUniverseManager} from "../src/interfaces/IUniverseManager.sol";
import {GraduationPricing} from "../src/libraries/GraduationPricing.sol";
import {NodeCreationOptions, NodeVisibilityOptions} from "../src/libraries/NodeOptions.sol";
import {WETH9} from "./tokens/WETH9.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

contract GradToken is ERC20 {
    constructor(address to, uint256 amount) ERC20("Universe", "UNI") {
        _mint(to, amount);
    }
}

contract Stub {
    receive() external payable {}
}

/// Records the opening tick the manager asks for.
contract RecordingHook {
    int24 public startTick;
    bool public called;

    function supportsInterface(bytes4) external pure returns (bool) {
        return true;
    }

    function initializePool(
        address loar,
        address paired,
        int24 tickIfToken0IsLoar,
        int24 tickSpacing,
        address,
        bytes calldata
    ) external returns (PoolKey memory key) {
        startTick = tickIfToken0IsLoar;
        called = true;
        bool zero = loar < paired;
        key = PoolKey({
            currency0: Currency.wrap(zero ? loar : paired),
            currency1: Currency.wrap(zero ? paired : loar),
            fee: 0x800000,
            tickSpacing: tickSpacing,
            hooks: IHooks(address(this))
        });
    }
}

/// Records the LP range the manager asks for and pulls the funds.
contract RecordingLocker {
    int24[] public tickLower;
    int24[] public tickUpper;
    uint16[] public positionBps;
    int24 public poolStartTick;
    uint256 public tokens;
    uint256 public paired;

    function supportsInterface(bytes4) external pure returns (bool) {
        return true;
    }

    function placeLiquidity(
        IUniverseManager.LockerConfig memory lc,
        IUniverseManager.PoolConfig memory pc,
        PoolKey memory,
        uint256 poolSupply,
        address token,
        uint256 pairedAmount
    ) external returns (uint256) {
        tickLower = lc.tickLower;
        tickUpper = lc.tickUpper;
        positionBps = lc.positionBps;
        poolStartTick = pc.tickIfToken0IsLoar;
        tokens = poolSupply;
        paired = pairedAmount;
        IERC20(token).transferFrom(msg.sender, address(this), poolSupply);
        IERC20(pc.pairedToken).transferFrom(msg.sender, address(this), pairedAmount);
        return 1;
    }

    function rangeCount() external view returns (uint256) {
        return tickLower.length;
    }
}

contract FakeTokenDeployer {
    address public token;
    address public curve;
    address public governor;
    uint256 public reserve;

    constructor(uint256 _reserve) {
        reserve = _reserve;
    }

    function deployTokenAndGovernance(IUniverseManager.DeploymentConfig memory, uint256)
        external
        returns (address, address, address)
    {
        curve = address(new Stub());
        governor = address(new Stub());
        token = address(new GradToken(curve, reserve));
        return (token, governor, curve);
    }
}

contract UniverseManagerGraduationTest is Test {
    UniverseManager manager;
    WETH9 weth;
    RecordingHook hook;
    RecordingLocker locker;
    FakeTokenDeployer deployer;
    address creator = address(0xC12EA70A);

    // pump.fun-style deployer: 1/3 of an 80% curve allocation is the LP reserve.
    uint256 constant RESERVE = 266_666_666_666_666_666_666_666_667;
    uint256 constant RAISED = 4.05 ether; // 4 ETH raise + 0.05 ETH seed

    function setUp() public {
        weth = new WETH9();
        manager = new UniverseManager(address(0xFEE), address(weth));
        manager.setUniverseFactory(address(new UniverseFactory(address(manager))));
        hook = new RecordingHook();
        locker = new RecordingLocker();
        deployer = new FakeTokenDeployer(RESERVE);
        manager.setTokenDeployer(address(deployer));
        manager.setHook(address(hook), true);
        manager.setLocker(address(locker), address(hook), true);
    }

    function _config(int24 tick, int24 spacing, int24 lower, int24 upper)
        internal
        view
        returns (IUniverseManager.DeploymentConfig memory c)
    {
        c.poolConfig = IUniverseManager.PoolConfig({
            hook: address(hook),
            pairedToken: address(weth),
            tickIfToken0IsLoar: tick,
            tickSpacing: spacing,
            poolData: ""
        });
        int24[] memory lo = new int24[](1);
        int24[] memory up = new int24[](1);
        uint16[] memory bps = new uint16[](1);
        lo[0] = lower;
        up[0] = upper;
        bps[0] = 10_000;
        address[] memory who = new address[](1);
        who[0] = creator;
        uint16[] memory rbps = new uint16[](1);
        rbps[0] = 10_000;
        c.lockerConfig = IUniverseManager.LockerConfig({
            locker: address(locker),
            rewardAdmins: who,
            rewardRecipients: who,
            rewardBps: rbps,
            tickLower: lo,
            tickUpper: up,
            positionBps: bps,
            lockerData: ""
        });
    }

    function _launch(IUniverseManager.DeploymentConfig memory c) internal returns (uint256 id) {
        vm.deal(creator, 1 ether);
        vm.startPrank(creator);
        (id,) = manager.createUniverse{value: manager.mintFee()}(
            "U", "img", "d", NodeCreationOptions.PUBLIC, NodeVisibilityOptions.PUBLIC, creator
        );
        manager.deployUniverseToken(c, id);
        vm.stopPrank();
    }

    function _graduate(uint256 id) internal {
        address curve = deployer.curve();
        address token = deployer.token();
        vm.deal(curve, RAISED);
        vm.startPrank(curve);
        IERC20(token).approve(address(manager), RESERVE);
        manager.graduateFromBondingCurve{value: RAISED}(id, RAISED, RESERVE, token);
        vm.stopPrank();
    }

    /// The inflated-tick attack from the audit: start ≈ fair + 46,000 ticks
    /// (≈99.5× price) with a narrow range around it. Graduation must ignore it.
    function test_graduation_ignoresInflatedCreatorTickAndRange() public {
        int24 attackTick = -180_000 + 46_000;
        uint256 id = _launch(_config(attackTick, 200, attackTick - 200, attackTick + 200));
        _graduate(id);

        int24 fair = GraduationPricing.canonicalTick(RAISED, RESERVE);
        // ln(4.05e18 / 2.6667e26) / ln(1.0001) ≈ -180036.9
        assertEq(fair, -180_037, "canonical tick from graduated amounts");
        assertEq(hook.startTick(), fair, "pool opens at the fair price, not the creator tick");
        assertEq(locker.poolStartTick(), fair, "locker sees the same start tick");

        assertEq(locker.rangeCount(), 1, "one position");
        assertEq(locker.tickLower(0), -887_200, "full range lower");
        assertEq(locker.tickUpper(0), 887_200, "full range upper");
        assertEq(locker.positionBps(0), 10_000);
        assertEq(locker.paired(), RAISED, "all raised WETH goes to the LP");
        assertEq(locker.tokens(), RESERVE, "all reserve tokens go to the LP");
    }

    /// The honest client config (computeGraduationTicks) also ends up at the
    /// fair tick, within one tick spacing of what the client computed.
    function test_graduation_honestConfigStillWorks() public {
        uint256 id = _launch(_config(-180_200, 200, -887_200, 887_200));
        _graduate(id);
        int24 start = hook.startTick();
        assertTrue(start > -180_200 - 200 && start < -180_200 + 400, "close to client tick");
    }

    function test_deploy_rejectsInvalidTickSpacing() public {
        vm.deal(creator, 1 ether);
        vm.startPrank(creator);
        (uint256 id,) = manager.createUniverse{value: manager.mintFee()}(
            "U", "img", "d", NodeCreationOptions.PUBLIC, NodeVisibilityOptions.PUBLIC, creator
        );
        IUniverseManager.DeploymentConfig memory c = _config(0, 0, -887_200, 887_200);
        vm.expectRevert(GraduationPricing.InvalidTickSpacing.selector);
        manager.deployUniverseToken(c, id);
        vm.stopPrank();
    }

    function testFuzz_canonicalTick_bracketsPrice(uint96 eth, uint128 tokens) public pure {
        vm.assume(eth > 1e6 && tokens > 1e6);
        vm.assume(uint256(eth) < uint256(tokens) * 1e12 && uint256(tokens) < uint256(eth) * 1e12);
        int24 tick = GraduationPricing.canonicalTick(eth, tokens);
        // price(tick) <= eth/tokens < price(tick + 1), in sqrtPriceX96 terms.
        uint256 sqrtP = uint256(TickMath.getSqrtPriceAtTick(tick));
        uint256 sqrtNext = uint256(TickMath.getSqrtPriceAtTick(tick + 1));
        // (sqrtP^2 / 2^192) <= eth / tokens  <=>  sqrtP^2 * tokens <= eth * 2^192
        assertLe((sqrtP * sqrtP / (1 << 96)) * tokens / (1 << 96), uint256(eth));
        assertGt((sqrtNext * sqrtNext / (1 << 96)) * tokens / (1 << 96) + 1, uint256(eth));
    }
}
