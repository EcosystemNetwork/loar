// SPDX-License-Identifier: MIT
pragma solidity =0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/interfaces/IERC20.sol";
import {UniverseManager} from "../src/UniverseManager.sol";
import {UniverseFactory} from "../src/factories/UniverseFactory.sol";
import {IUniverseManager} from "../src/interfaces/IUniverseManager.sol";
import {ILoarHook} from "../src/interfaces/ILoarHook.sol";
import {ILoarHookStaticFee} from "../src/interfaces/ILoarHookStaticFee.sol";
import {LoarHookStaticFee} from "../src/hooks/LoarHookStaticFee.sol";
import {NodeCreationOptions, NodeVisibilityOptions} from "../src/libraries/NodeOptions.sol";
import {WETH9} from "./tokens/WETH9.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {HookMiner} from "@uniswap/v4-periphery/src/utils/HookMiner.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

contract HookGradToken is ERC20 {
    constructor(address to, uint256 amount) ERC20("Universe", "UNI") {
        _mint(to, amount);
    }
}

contract HookGradStub {
    receive() external payable {}
}

/// Pulls graduation inventory so UniverseManager can finish after initializePool.
contract HookGradLocker {
    function supportsInterface(bytes4) external pure returns (bool) {
        return true;
    }

    function placeLiquidity(
        IUniverseManager.LockerConfig memory,
        IUniverseManager.PoolConfig memory pc,
        PoolKey memory,
        uint256 poolSupply,
        address token,
        uint256 pairedAmount
    ) external returns (uint256) {
        IERC20(token).transferFrom(msg.sender, address(this), poolSupply);
        IERC20(pc.pairedToken).transferFrom(msg.sender, address(this), pairedAmount);
        return 1;
    }
}

contract HookGradTokenDeployer {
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
        curve = address(new HookGradStub());
        governor = address(new HookGradStub());
        token = address(new HookGradToken(curve, reserve));
        return (token, governor, curve);
    }
}

/// End-to-end: real PoolManager + mined LoarHookStaticFee. The previous
/// `_beforeInitialize` implementation reverted unconditionally, which bricked
/// factory `initializePool` and bonding-curve graduation.
contract LoarHookGraduationTest is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    IPoolManager internal manager;
    UniverseManager internal universeManager;
    WETH9 internal weth;
    LoarHookStaticFee internal hook;
    HookGradLocker internal locker;
    HookGradTokenDeployer internal deployer;

    address internal creator = address(0xC12EA70A);
    address internal attacker = address(0xBEEF);

    uint256 constant RESERVE = 266_666_666_666_666_666_666_666_667;
    uint256 constant RAISED = 4.05 ether;

    uint160 constant HOOK_FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG
            | Hooks.AFTER_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
            | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG
    );

    function setUp() public {
        manager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        weth = new WETH9();
        universeManager = new UniverseManager(address(0xFEE), address(weth));
        universeManager.setUniverseFactory(address(new UniverseFactory(address(universeManager))));

        bytes memory constructorArgs =
            abi.encode(address(manager), address(universeManager), address(weth));
        (address hookAddress, bytes32 salt) = HookMiner.find(
            address(this), HOOK_FLAGS, type(LoarHookStaticFee).creationCode, constructorArgs
        );
        hook = new LoarHookStaticFee{salt: salt}(
            address(manager), address(universeManager), address(weth)
        );
        require(address(hook) == hookAddress, "hook address mismatch");

        locker = new HookGradLocker();
        deployer = new HookGradTokenDeployer(RESERVE);
        universeManager.setTokenDeployer(address(deployer));
        universeManager.setHook(address(hook), true);
        universeManager.setLocker(address(locker), address(hook), true);
    }

    function _poolData() internal pure returns (bytes memory) {
        return abi.encode(ILoarHookStaticFee.PoolStaticConfigVars({loarFee: 3000, pairedFee: 3000}));
    }

    function test_hookAddressHasBeforeInitializeFlag() public view {
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, HOOK_FLAGS);
        assertTrue(hook.getHookPermissions().beforeInitialize);
    }

    function test_factoryInitializePool_succeedsOnRealPoolManager() public {
        HookGradToken token = new HookGradToken(address(this), 1_000_000 ether);

        vm.prank(address(universeManager));
        PoolKey memory key = hook.initializePool(
            address(token), address(weth), -180_037, 200, address(locker), _poolData()
        );

        (uint160 sqrtPriceX96,,,) = manager.getSlot0(key.toId());
        assertGt(sqrtPriceX96, 0, "pool must be initialized");
        assertGt(hook.poolCreationTimestamp(key.toId()), 0);
        assertEq(hook.loarFee(key.toId()), 3000);
    }

    function test_externalInitialize_revertsUnsupportedPath() public {
        HookGradToken token = new HookGradToken(address(this), 1_000_000 ether);
        bool token0IsLoar = address(token) < address(weth);
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(token0IsLoar ? address(token) : address(weth)),
            currency1: Currency.wrap(token0IsLoar ? address(weth) : address(token)),
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: 200,
            hooks: IHooks(address(hook))
        });

        vm.prank(attacker);
        vm.expectRevert();
        manager.initialize(key, TickMath.getSqrtPriceAtTick(-180_037));
    }

    function test_initializePool_revertsForNonFactory() public {
        HookGradToken token = new HookGradToken(address(this), 1_000_000 ether);
        vm.prank(attacker);
        vm.expectRevert(ILoarHook.OnlyFactory.selector);
        hook.initializePool(
            address(token), address(weth), -180_037, 200, address(locker), _poolData()
        );
    }

    function test_graduateFromBondingCurve_initializesRealPool() public {
        IUniverseManager.DeploymentConfig memory c;
        c.poolConfig = IUniverseManager.PoolConfig({
            hook: address(hook),
            pairedToken: address(weth),
            tickIfToken0IsLoar: -180_200,
            tickSpacing: 200,
            poolData: _poolData()
        });
        int24[] memory lo = new int24[](1);
        int24[] memory up = new int24[](1);
        uint16[] memory bps = new uint16[](1);
        lo[0] = -887_200;
        up[0] = 887_200;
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

        vm.deal(creator, 1 ether);
        vm.startPrank(creator);
        (uint256 id,) = universeManager.createUniverse{value: universeManager.mintFee()}(
            "U", "img", "d", NodeCreationOptions.PUBLIC, NodeVisibilityOptions.PUBLIC, creator
        );
        universeManager.deployUniverseToken(c, id);
        vm.stopPrank();

        address curve = deployer.curve();
        address token = deployer.token();
        vm.deal(curve, RAISED);
        vm.startPrank(curve);
        IERC20(token).approve(address(universeManager), RESERVE);
        universeManager.graduateFromBondingCurve{value: RAISED}(id, RAISED, RESERVE, token);
        vm.stopPrank();

        bool token0IsLoar = token < address(weth);
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(token0IsLoar ? token : address(weth)),
            currency1: Currency.wrap(token0IsLoar ? address(weth) : token),
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: 200,
            hooks: IHooks(address(hook))
        });
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(key.toId());
        assertGt(sqrtPriceX96, 0, "graduation must initialize the Uniswap v4 pool");
        assertGt(hook.poolCreationTimestamp(key.toId()), 0);
        assertEq(IERC20(token).balanceOf(address(locker)), RESERVE);
        assertEq(weth.balanceOf(address(locker)), RAISED);
    }
}
